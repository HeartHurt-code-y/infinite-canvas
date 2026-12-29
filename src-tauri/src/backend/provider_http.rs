//! 生成供应商共用的出站策略。系统代理只在直连尚未发出请求时兜底。

use std::sync::{Arc, Mutex};

use futures_util::{TryStreamExt, stream};
use http_body_util::BodyExt;
use hyper_util::client::proxy::matcher::Matcher;
use reqwest::{Body, Client, ClientBuilder, RequestBuilder, Response};

#[derive(Clone)]
pub(super) struct ProviderHttp {
    pub direct: Client,
    pub system: Client,
    proxies: Arc<Matcher>,
}

impl ProviderHttp {
    pub fn new(builder: impl Fn() -> ClientBuilder) -> reqwest::Result<Self> {
        Ok(Self {
            direct: builder().no_proxy().build()?,
            system: builder().build()?,
            proxies: Arc::new(Matcher::from_system()),
        })
    }

    pub async fn send(&self, builder: RequestBuilder) -> reqwest::Result<Response> {
        let mut request = builder.build()?;
        let url = request.url();
        // 按实际主机判断，防止改名、冻结的旧任务或自定义连接改变 MAIGateway 的线路。
        let fixed_direct = url.host_str().is_some_and(|host| host.trim_end_matches('.') == "mai.anquan.info");
        let origin = url.origin().ascii_serialization();
        if fixed_direct || !origin.parse().is_ok_and(|uri| self.proxies.intercept(&uri).is_some()) {
            return self.direct.execute(request).await;
        }

        // multipart 的文件流不能克隆。直连首次读取时才取走原始流，未取走才可转交代理。
        let mut pending = None;
        let mut retry = request.try_clone();
        if retry.is_none() {
            let slot = Arc::new(Mutex::new(request.body_mut().take()));
            retry = request.try_clone();
            pending = Some(Arc::clone(&slot));
            *request.body_mut() = Some(Body::wrap_stream(stream::once(async move {
                slot.lock().unwrap_or_else(|e| e.into_inner()).take()
                    .map(|body| body.into_data_stream().map_err(std::io::Error::other))
                    .ok_or_else(|| std::io::Error::other("upload stream already consumed"))
            }).try_flatten()));
        }

        let error = match self.direct.execute(request).await {
            Err(error) if error.is_connect() => error,
            result => return result,
        };
        let Some(mut retry) = retry else { return Err(error) };
        // 下载可跟随 CDN 重定向。跳转后的连接失败不代表最初的请求未送达。
        if error.url() != Some(retry.url()) {
            return Err(error);
        }
        if let Some(slot) = pending {
            let Some(body) = slot.lock().unwrap_or_else(|e| e.into_inner()).take() else { return Err(error) };
            *retry.body_mut() = Some(body);
        }
        tauri_plugin_log::log::warn!(
            "[provider] 直连未建立，改用系统代理一次：{origin}"
        );
        self.system.execute(retry).await
    }
}
