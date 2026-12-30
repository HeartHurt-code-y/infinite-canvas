use serde::{Deserialize, Serialize};
use std::net::UdpSocket;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VcamPosePacket {
    pub yaw: f64,
    pub pitch: f64,
    pub roll: f64,
    pub dx: f64,
    pub dy: f64,
    pub dz: f64,
    pub fov: f64,
    pub lock_horizon: bool,
    pub locked: bool,
    pub client_ts_ms: u64,
}

impl Default for VcamPosePacket {
    fn default() -> Self {
        Self {
            yaw: 0.0,
            pitch: 0.0,
            roll: 0.0,
            dx: 0.0,
            dy: 0.0,
            dz: 0.0,
            fov: 42.0,
            lock_horizon: true,
            locked: false,
            client_ts_ms: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VcamStatusSnapshot {
    pub running: bool,
    pub url: Option<String>,
    pub lan_ip: Option<String>,
    pub port: Option<u16>,
    pub connected: bool,
    pub packets_received: u64,
    pub sample_interval_ms: f64,
    pub estimated_rtt_ms: f64,
    pub jitter_ms: f64,
    pub last_packet_at_ms: u64,
    pub last_pose: VcamPosePacket,
}

impl Default for VcamStatusSnapshot {
    fn default() -> Self {
        Self {
            running: false,
            url: None,
            lan_ip: None,
            port: None,
            connected: false,
            packets_received: 0,
            sample_interval_ms: 0.0,
            estimated_rtt_ms: 0.0,
            jitter_ms: 0.0,
            last_packet_at_ms: 0,
            last_pose: VcamPosePacket::default(),
        }
    }
}

struct VcamRuntime {
    status: Arc<Mutex<VcamStatusSnapshot>>,
    shutdown: Option<oneshot::Sender<()>>,
}

static VCAM_RUNTIME: OnceLock<Mutex<VcamRuntime>> = OnceLock::new();

fn runtime_slot() -> &'static Mutex<VcamRuntime> {
    VCAM_RUNTIME.get_or_init(|| {
        Mutex::new(VcamRuntime {
            status: Arc::new(Mutex::new(VcamStatusSnapshot::default())),
            shutdown: None,
        })
    })
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn detect_lan_ipv4() -> String {
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                return addr.ip().to_string();
            }
        }
    }
    "127.0.0.1".to_string()
}

const MOBILE_VCAM_HTML: &str = r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<title>3D-BOX 手机虚拟相机 (Phone VCam)</title>
<style>
  * { box-sizing: border-box; user-select: none; -webkit-user-select: none; }
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #121214; color: #f5f5f7; display: flex; flex-direction: column; height: 100dvh; overflow: hidden; }
  header { padding: 12px 16px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #ffffff1a; font-size: 13px; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 99px; background: #3fdafd; margin-right: 6px; }
  main { flex: 1; display: flex; flex-direction: column; padding: 14px; gap: 12px; }
  .pad { flex: 1; border-radius: 16px; border: 1px solid #ffffff20; background: radial-gradient(circle at center, #1e2430, #15171c); display: grid; place-items: center; touch-action: none; position: relative; }
  .pad small { color: #ffffff70; pointer-events: none; text-align: center; line-height: 1.5; }
  .controls { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
  button { padding: 11px 12px; border-radius: 10px; border: 1px solid #ffffff22; background: #1f1f24; color: #fff; font-size: 13px; }
  button.active { background: #3fdafd; color: #000; border-color: #3fdafd; font-weight: 600; }
  label { display: flex; align-items: center; gap: 10px; font-size: 12px; color: #ffffffa8; }
  input[type=range] { flex: 1; }
</style>
</head>
<body>
<header>
  <span><i class="dot"></i>3D-BOX Phone VCam</span>
  <span id="stat">待连接</span>
</header>
<main>
  <div id="pad" class="pad"><small>滑动此区域平移机位 (XZ)<br/>晃动手机即可同步陀螺仪朝向</small></div>
  <label>高度 Y <input id="dy" type="range" min="-6" max="10" step="0.1" value="0" /></label>
  <label>视野 FOV <input id="fov" type="range" min="18" max="95" step="1" value="42" /></label>
  <div class="controls">
    <button id="gyro">启用陀螺仪</button>
    <button id="horizon" class="active">保持水平</button>
    <button id="lock">临时锁定</button>
    <button id="reset">归零复位</button>
  </div>
</main>
<script>
const state = { yaw: 0, pitch: 0, roll: 0, dx: 0, dy: 0, dz: 0, fov: 42, lockHorizon: true, locked: false };
let baseAlpha = null, lastTouch = null, sent = 0;
const stat = document.getElementById('stat');
const pad = document.getElementById('pad');
pad.addEventListener('pointerdown', e => { lastTouch = [e.clientX, e.clientY]; pad.setPointerCapture(e.pointerId); });
pad.addEventListener('pointermove', e => {
  if (!lastTouch || state.locked) return;
  const dx = (e.clientX - lastTouch[0]) * 0.025;
  const dz = (e.clientY - lastTouch[1]) * 0.025;
  lastTouch = [e.clientX, e.clientY];
  state.dx = Math.max(-40, Math.min(40, state.dx + dx));
  state.dz = Math.max(-40, Math.min(40, state.dz + dz));
});
pad.addEventListener('pointerup', () => { lastTouch = null; });
document.getElementById('dy').addEventListener('input', e => { state.dy = Number(e.target.value); });
document.getElementById('fov').addEventListener('input', e => { state.fov = Number(e.target.value); });
document.getElementById('horizon').addEventListener('click', e => {
  state.lockHorizon = !state.lockHorizon;
  e.target.classList.toggle('active', state.lockHorizon);
});
document.getElementById('lock').addEventListener('click', e => {
  state.locked = !state.locked;
  e.target.classList.toggle('active', state.locked);
});
document.getElementById('reset').addEventListener('click', () => {
  baseAlpha = null;
  Object.assign(state, { yaw: 0, pitch: 0, roll: 0, dx: 0, dy: 0, dz: 0, fov: 42 });
  document.getElementById('dy').value = '0';
  document.getElementById('fov').value = '42';
});
function bindGyro() {
  window.addEventListener('deviceorientation', e => {
    if (state.locked) return;
    if (typeof e.alpha === 'number') {
      if (baseAlpha === null) baseAlpha = e.alpha;
      state.yaw = ((e.alpha - baseAlpha) * Math.PI) / 180;
    }
    if (typeof e.beta === 'number') state.pitch = ((e.beta - 65) * Math.PI) / 180;
    if (typeof e.gamma === 'number') state.roll = state.lockHorizon ? 0 : (e.gamma * Math.PI) / 180;
  });
}
document.getElementById('gyro').addEventListener('click', async e => {
  if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
    try { await DeviceOrientationEvent.requestPermission(); } catch {}
  }
  bindGyro();
  e.target.classList.add('active');
  e.target.textContent = '陀螺仪已开启';
});
bindGyro();
setInterval(async () => {
  const t0 = Date.now();
  try {
    const res = await fetch('/pose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...state, clientTsMs: t0 })
    });
    if (res.ok) {
      sent++;
      stat.textContent = `已同步 #${sent} · ${Date.now() - t0}ms`;
    }
  } catch { stat.textContent = '重连中…'; }
}, 33);
</script>
</body>
</html>"#;

async fn handle_client(mut stream: tokio::net::TcpStream, status: Arc<Mutex<VcamStatusSnapshot>>) {
    let mut buf = vec![0u8; 8192];
    let Ok(n) = stream.read(&mut buf).await else {
        return;
    };
    if n == 0 {
        return;
    }
    let req = String::from_utf8_lossy(&buf[..n]);
    let first_line = req.lines().next().unwrap_or("");

    if first_line.starts_with("POST /pose") {
        if let Some(body_idx) = req.find("\r\n\r\n") {
            let body = &req[body_idx + 4..];
            if let Ok(packet) = serde_json::from_str::<VcamPosePacket>(body.trim()) {
                let now = now_ms();
                if let Ok(mut guard) = status.lock() {
                    let prev = guard.last_packet_at_ms;
                    if prev > 0 && now >= prev {
                        let interval = (now - prev) as f64;
                        let prev_avg = if guard.sample_interval_ms > 0.0 {
                            guard.sample_interval_ms
                        } else {
                            interval
                        };
                        guard.jitter_ms = guard.jitter_ms * 0.8 + (interval - prev_avg).abs() * 0.2;
                        guard.sample_interval_ms = prev_avg * 0.8 + interval * 0.2;
                    }
                    if packet.client_ts_ms > 0 && now >= packet.client_ts_ms {
                        let rtt = (now - packet.client_ts_ms).min(2000) as f64;
                        guard.estimated_rtt_ms = if guard.estimated_rtt_ms > 0.0 {
                            guard.estimated_rtt_ms * 0.75 + rtt * 0.25
                        } else {
                            rtt
                        };
                    }
                    guard.connected = true;
                    guard.packets_received = guard.packets_received.saturating_add(1);
                    guard.last_packet_at_ms = now;
                    guard.last_pose = packet;
                }
            }
        }
        let body = format!("{{\"ok\":true,\"serverTsMs\":{}}}", now_ms());
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        let _ = stream.write_all(resp.as_bytes()).await;
        return;
    }

    if first_line.starts_with("OPTIONS ") {
        let resp = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: POST, GET, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nConnection: close\r\n\r\n";
        let _ = stream.write_all(resp.as_bytes()).await;
        return;
    }

    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        MOBILE_VCAM_HTML.len(),
        MOBILE_VCAM_HTML
    );
    let _ = stream.write_all(resp.as_bytes()).await;
}

#[tauri::command]
pub async fn start_vcam_server() -> Result<VcamStatusSnapshot, String> {
    {
        let guard = runtime_slot()
            .lock()
            .map_err(|_| "VCam 状态锁异常".to_string())?;
        if let Ok(st) = guard.status.lock() {
            if st.running {
                return Ok(st.clone());
            }
        }
    }

    let listener = TcpListener::bind("0.0.0.0:0")
        .await
        .map_err(|e| format!("启动 Phone VCam 局域网服务失败: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("获取 VCam 端口失败: {e}"))?
        .port();
    let lan_ip = detect_lan_ipv4();
    let url = format!("http://{lan_ip}:{port}/");

    let status_arc = Arc::new(Mutex::new(VcamStatusSnapshot {
        running: true,
        url: Some(url),
        lan_ip: Some(lan_ip),
        port: Some(port),
        ..VcamStatusSnapshot::default()
    }));
    let (tx, mut rx) = oneshot::channel::<()>();

    let status_clone = Arc::clone(&status_arc);
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut rx => break,
                accepted = listener.accept() => {
                    if let Ok((stream, _)) = accepted {
                        let st = Arc::clone(&status_clone);
                        tokio::spawn(handle_client(stream, st));
                    }
                }
            }
        }
        if let Ok(mut guard) = status_clone.lock() {
            guard.running = false;
            guard.connected = false;
        }
    });

    let snapshot = {
        let mut guard = runtime_slot()
            .lock()
            .map_err(|_| "VCam 状态锁异常".to_string())?;
        if let Some(prev) = guard.shutdown.take() {
            let _ = prev.send(());
        }
        guard.status = Arc::clone(&status_arc);
        guard.shutdown = Some(tx);
        status_arc
            .lock()
            .map(|s| s.clone())
            .unwrap_or_default()
    };

    Ok(snapshot)
}

#[tauri::command]
pub async fn stop_vcam_server() -> Result<VcamStatusSnapshot, String> {
    let mut guard = runtime_slot()
        .lock()
        .map_err(|_| "VCam 状态锁异常".to_string())?;
    if let Some(tx) = guard.shutdown.take() {
        let _ = tx.send(());
    }
    if let Ok(mut st) = guard.status.lock() {
        st.running = false;
        st.connected = false;
        return Ok(st.clone());
    }
    Ok(VcamStatusSnapshot::default())
}

#[tauri::command]
pub async fn poll_vcam_state() -> Result<VcamStatusSnapshot, String> {
    let guard = runtime_slot()
        .lock()
        .map_err(|_| "VCam 状态锁异常".to_string())?;
    let mut snap = guard
        .status
        .lock()
        .map(|s| s.clone())
        .unwrap_or_default();
    if snap.connected && snap.last_packet_at_ms > 0 && now_ms().saturating_sub(snap.last_packet_at_ms) > 3500 {
        snap.connected = false;
    }
    Ok(snap)
}
