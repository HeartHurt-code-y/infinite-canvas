# Vendored Wry 0.58.2

本目录以 [crates.io 的 Wry 0.58.2](https://crates.io/crates/wry/0.58.2) 为基准。上游发布包的 SHA-256 为
a9fadb3ce0a4ec6f7acddf364af8bbf14f5a1e532e5d5eed3b8141cdd3b3a774。
Tauri 2.13 的 Wry 运行时要求 Wry 0.58.2 或同系列的兼容版本。主仓通过
[patch.crates-io] 指向本目录。上游的许可证、清单与锁文件随源码保留。

Wry 上游已经启用 objc2-foundation 的 block2，并用 NSData::from_vec 接管 Owned 响应体。
0.58.2 的 TaskKeyGuard 负责在异步应答和提前退出时回收协议任务。应用保留这两条上游实现。

本地补丁集中在 src/wkwebview/class/url_scheme_handler.rs。

- 处理缺失的 WebKit 请求 URL、方法和头值。协议状态锁中毒后仍能取回原有状态。
- 验证请求体流返回的长度，防止负值或越界长度触发 Rust panic。
- 用 objc2::exception::catch 保护 NSHTTPURLResponse 和 NSData 的构造，以及 404 应答的回写。单次应答遇到 Foundation 异常时结束该应答，保留进程与其他协议任务。
- 沿用上游的响应校验、零拷贝和任务回收。主仓保留 panic unwind。

升级时先用目标版本的发布包覆盖上游部分，再对照对应版本的 url_scheme_handler.rs 移植仍需要的补丁。
Windows WebView2 编译与运行不会覆盖这个 Apple 平台文件。macOS 验证应覆盖本地大图或视频、404 应答以及应答进行中的刷新和关闭。
