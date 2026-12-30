//! 生成供应商共用的出站策略：直连优先，连接未建立时按需刷新系统代理并短期记忆需走代理的源站。

use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
use futures_util::{TryStreamExt, stream};
use http_body_util::BodyExt;
use hyper_util::client::proxy::matcher::Matcher;
use reqwest::{Body, Client, ClientBuilder, Proxy, Request, RequestBuilder, Response, Url};

/// 某源站直连失败且代理成功后，优先走系统代理的短期记忆窗口。
const PROXY_PREFERENCE_TTL: Duration = Duration::from_secs(5 * 60);
const MAX_PROXY_ORIGINS: usize = 64;

#[derive(Clone)]
pub(super) struct ProviderHttp {
    pub direct: Client,
    pub system: Client,
    proxies: Arc<RwLock<Matcher>>,
    proxy_origins: Arc<Mutex<HashMap<String, Instant>>>,
}

impl ProviderHttp {
    pub fn new(builder: impl Fn() -> ClientBuilder) -> reqwest::Result<Self> {
        let proxies = Arc::new(RwLock::new(Matcher::from_system()));
        let proxy_matcher = Arc::clone(&proxies);
        let dynamic_proxy = Proxy::custom(move |url| {
            let origin = url.origin().ascii_serialization();
            let matcher = proxy_matcher.read().unwrap_or_else(|e| e.into_inner());
            resolve_proxy_url(&matcher, &origin)
        });
        Ok(Self {
            direct: builder().no_proxy().build()?,
            system: builder().no_proxy().proxy(dynamic_proxy).build()?,
            proxies,
            proxy_origins: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    pub async fn send(&self, builder: RequestBuilder) -> reqwest::Result<Response> {
        let request = builder.build()?;
        let url = request.url();
        // 按实际主机判断，防止改名、冻结的旧任务或自定义连接改变 MAIGateway 的线路。
        let fixed_direct =
            url.host_str().is_some_and(|host| host.trim_end_matches('.') == "mai.anquan.info");
        if fixed_direct {
            return self.direct.execute(request).await;
        }

        let origin = url.origin().ascii_serialization();
        if self.prefers_proxy(&origin) {
            if let Some(old_proxy) = self.proxy_for_origin(&origin) {
                let (primary, backup) = RetryableRequest::prepare(request);
                let error = match self.system.execute(primary).await {
                    Err(error) if error.is_connect() => error,
                    result => return result,
                };
                let Some(retry) = backup.into_retry(&error) else {
                    return Err(error);
                };
                let new_proxy = self.refresh_proxy_for_origin(&origin);
                if new_proxy.is_some() && new_proxy != Some(old_proxy) {
                    tauri_plugin_log::log::warn!(
                        "[provider] 原系统代理未建立，检测到系统代理配置变更，改用新代理重试：{origin}"
                    );
                    let response = self.system.execute(retry).await?;
                    self.remember_proxy(origin);
                    return Ok(response);
                }
                self.forget_proxy(&origin);
                tauri_plugin_log::log::warn!(
                    "[provider] 系统代理未建立，回退直连重试：{origin}"
                );
                return self.direct.execute(retry).await;
            }
            self.forget_proxy(&origin);
        }

        let (primary, backup) = RetryableRequest::prepare(request);
        let error = match self.direct.execute(primary).await {
            Err(error) if error.is_connect() => error,
            result => return result,
        };
        let Some(retry) = backup.into_retry(&error) else {
            return Err(error);
        };
        // 仅在直连建连失败时重新读取系统代理，热路径零注册表/系统配置开销，
        // 同时让启动应用后临时开启或切换端口的系统代理无需重启即可生效。
        if self.refresh_proxy_for_origin(&origin).is_none() {
            return Err(error);
        }
        tauri_plugin_log::log::warn!(
            "[provider] 直连未建立，改用系统代理一次：{origin}"
        );
        let response = self.system.execute(retry).await?;
        self.remember_proxy(origin);
        Ok(response)
    }

    fn proxy_for_origin(&self, origin: &str) -> Option<Url> {
        let matcher = self.proxies.read().unwrap_or_else(|e| e.into_inner());
        resolve_proxy_url(&matcher, origin)
    }

    fn refresh_proxy_for_origin(&self, origin: &str) -> Option<Url> {
        let fresh = Matcher::from_system();
        let matched = resolve_proxy_url(&fresh, origin);
        *self.proxies.write().unwrap_or_else(|e| e.into_inner()) = fresh;
        matched
    }

    fn prefers_proxy(&self, origin: &str) -> bool {
        let now = Instant::now();
        let mut origins = self.proxy_origins.lock().unwrap_or_else(|e| e.into_inner());
        match origins.get(origin).copied() {
            Some(expires_at) if expires_at > now => true,
            Some(_) => {
                origins.remove(origin);
                false
            }
            None => false,
        }
    }

    fn remember_proxy(&self, origin: String) {
        let now = Instant::now();
        let mut origins = self.proxy_origins.lock().unwrap_or_else(|e| e.into_inner());
        origins.retain(|_, expires_at| *expires_at > now);
        if origins.len() >= MAX_PROXY_ORIGINS && !origins.contains_key(&origin) {
            if let Some(oldest) = origins
                .iter()
                .min_by_key(|(_, expires_at)| **expires_at)
                .map(|(key, _)| key.clone())
            {
                origins.remove(&oldest);
            }
        }
        origins.insert(origin, now + PROXY_PREFERENCE_TTL);
    }

    fn forget_proxy(&self, origin: &str) {
        self.proxy_origins
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(origin);
    }
}

struct RetryableRequest {
    retry: Option<Request>,
    pending_body: Option<Arc<Mutex<Option<Body>>>>,
}

impl RetryableRequest {
    fn prepare(mut request: Request) -> (Request, Self) {
        // multipart 的文件流不能克隆。主路径首次读取时才取走原始流，未取走才可转交备选线路。
        let mut pending_body = None;
        let mut retry = request.try_clone();
        if retry.is_none() {
            let slot = Arc::new(Mutex::new(request.body_mut().take()));
            retry = request.try_clone();
            pending_body = Some(Arc::clone(&slot));
            *request.body_mut() = Some(Body::wrap_stream(
                stream::once(async move {
                    slot.lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .take()
                        .map(|body| body.into_data_stream().map_err(std::io::Error::other))
                        .ok_or_else(|| std::io::Error::other("upload stream already consumed"))
                })
                .try_flatten(),
            ));
        }
        (request, Self { retry, pending_body })
    }

    fn into_retry(self, error: &reqwest::Error) -> Option<Request> {
        let mut retry = self.retry?;
        // 下载可跟随 CDN 重定向。跳转后的连接失败不代表最初的请求未送达。
        if error.url() != Some(retry.url()) {
            return None;
        }
        if let Some(slot) = self.pending_body {
            let body = slot.lock().unwrap_or_else(|e| e.into_inner()).take()?;
            *retry.body_mut() = Some(body);
        }
        Some(retry)
    }
}

fn resolve_proxy_url(matcher: &Matcher, origin: &str) -> Option<Url> {
    let intercept = origin.parse().ok().and_then(|uri| matcher.intercept(&uri))?;
    let mut proxy_url = Url::parse(&intercept.uri().to_string()).ok()?;
    if let Some((user, pass)) = intercept.raw_auth() {
        let _ = proxy_url.set_username(user);
        let _ = proxy_url.set_password(Some(pass));
    } else if let Some(encoded) = intercept
        .basic_auth()
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Basic "))
        && let Ok(decoded) = BASE64_STANDARD.decode(encoded.trim())
        && let Ok(pair) = String::from_utf8(decoded)
        && let Some((user, pass)) = pair.split_once(':')
    {
        let _ = proxy_url.set_username(user);
        let _ = proxy_url.set_password(Some(pass));
    }
    Some(proxy_url)
}
