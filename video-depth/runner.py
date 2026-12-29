"""Video Depth Anything Small, bounded-memory adaptation of upstream offline inference.

Retains upstream's 32-frame windows, ten keyframes, scale/shift alignment and
eight-frame interpolation. Only frames still needed by the next window stay in
RAM; aligned float depths live in a temporary memory map. No video leaves this PC.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import urllib.request
import sys
import logging


def report(stage, progress, message):
    print(json.dumps(dict(stage=stage, progress=progress, message=message)), flush=True)


def checkpoint(directory):
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / "video_depth_anything_vits.pth"
    digest = "13379300b739e659f076a59d52e9801bd8d38c541a7e71f73bbca4dcfb013609"
    def valid(p):
        if not p.is_file():
            return False
        with p.open("rb") as source:
            return hashlib.file_digest(source, "sha256").hexdigest() == digest
    if valid(target):
        return target
    report("downloading", 5, "正在下载深度模型（111 MB）…")
    url = "https://huggingface.co/depth-anything/Video-Depth-Anything-Small/resolve/256875362cff76724b920335dfb4b29dd611f66e/video_depth_anything_vits.pth"
    partial = target.with_suffix(".partial")
    total, block = 116440756, 4 * 1024 * 1024
    done = partial.stat().st_size if partial.exists() else 0
    if done > total or (done != total and done % block):
        partial.unlink(missing_ok=True)
        done = 0
    # Only append complete, range-verified blocks; retain those blocks on a
    # transport failure, so explicit retry does not download them a second time.
    with partial.open("ab") as out:
        while done < total:
            end = min(total, done + block) - 1
            request = urllib.request.Request(url + "?download=true&range_start=" + str(done),
                headers={"Range": f"bytes={done}-{end}"})
            for attempt in range(3):
                try:
                    with urllib.request.urlopen(request, timeout=90) as response:
                        if response.status != 206 or response.headers.get("Content-Range") != f"bytes {done}-{end}/{total}":
                            raise RuntimeError("模型下载返回了不完整的文件范围，请重试。")
                        data = response.read(end - done + 2)
                        if len(data) != end - done + 1:
                            raise RuntimeError("模型下载连接提前结束，请重试。")
                    break
                except Exception:
                    if attempt == 2:
                        raise
            out.write(data)
            out.flush()
            done += len(data)
            report("downloading", min(14, 5 + int(done / total * 9)), "正在下载深度模型…")
    if not valid(partial):
        partial.unlink(missing_ok=True)
        raise RuntimeError("深度模型校验失败，请重试下载。")
    partial.replace(target)
    return target


def main(args):
    report("preparing", 3, "正在加载运行环境…")
    import cv2
    import numpy as np
    import torch
    import torch.nn.functional as F
    from torchvision.transforms import Compose
    logging.getLogger("dinov2").setLevel(logging.ERROR)
    from video_depth_anything.video_depth import VideoDepthAnything, INFER_LEN, OVERLAP, KEYFRAMES, INTERP_LEN
    from video_depth_anything.util.transform import Resize, NormalizeImage, PrepareForNet
    from utils.util import compute_scale_and_shift, get_interpolate_frames

    weights = checkpoint(Path(args.models))
    device = "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"
    if device == "cuda":
        # SDPA avoids allocating the full DINOv2 attention matrix on laptop GPUs.
        from video_depth_anything.dinov2_layers.attention import Attention, MemEffAttention
        def sdpa(self, x, attn_bias=None):
            if attn_bias is not None:
                raise ValueError("不支持带偏置的注意力输入")
            b, n, c = x.shape
            q, k, v = self.qkv(x).reshape(b, n, 3, self.num_heads, c // self.num_heads).permute(2, 0, 3, 1, 4).unbind(0)
            out = F.scaled_dot_product_attention(q, k, v, dropout_p=0.0)
            return self.proj_drop(self.proj(out.transpose(1, 2).reshape(b, n, c)))
        Attention.forward = sdpa
        MemEffAttention.forward = sdpa
    report("preparing", 15, "正在加载深度模型（" + device.upper() + "）…")
    model = VideoDepthAnything(encoder="vits", features=64, out_channels=[48, 96, 192, 384])
    model.load_state_dict(torch.load(weights, map_location="cpu", weights_only=True), strict=True)
    model.to(device).eval()
    cap = cv2.VideoCapture(args.source)
    if not cap.isOpened():
        raise RuntimeError("无法解码源视频，请更换素材。")
    ok, first = cap.read()
    if not ok:
        cap.release()
        raise RuntimeError("源视频没有可读取的画面。")
    h, w = first.shape[:2]
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not np.isfinite(fps) or fps <= 0:
        raise RuntimeError("源视频帧率无效。")
    # Resolution denotes the short edge, matching LibTV's 480p / 720p choices.
    height, width = (args.resolution, round(w * args.resolution / h / 2) * 2) if h <= w else (round(h * args.resolution / w / 2) * 2, args.resolution)
    estimated = max(1, int(cap.get(cv2.CAP_PROP_FRAME_COUNT)))
    input_size = 518
    ratio = max(h, w) / min(h, w)
    if ratio > 1.78:
        input_size = max(14, round(int(input_size * 1.777 / ratio) / 14) * 14)
    transform = Compose([Resize(width=input_size, height=input_size, resize_target=False,
        keep_aspect_ratio=True, ensure_multiple_of=14, resize_method="lower_bound", image_interpolation_method=cv2.INTER_CUBIC),
        NormalizeImage(mean=[.485, .456, .406], std=[.229, .224, .225]), PrepareForNet()])
    pending, previous, references = [], None, []
    total, written, ended = 0, 0, False
    step = INFER_LEN - OVERLAP
    align_len = OVERLAP - INTERP_LEN
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    scratch_root = Path(args.output).with_suffix(".work")
    scratch_root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="depth-", dir=scratch_root) as scratch:
        raw = Path(scratch) / "depth.f32"
        last = first
        with raw.open("w+b") as depths:
            while True:
                frames = []
                for i in range(INFER_LEN):
                    if previous is not None and i < OVERLAP:
                        frame = last
                    elif total == 0:
                        frame, total = first, 1
                    elif not ended:
                        ok, frame = cap.read()
                        if ok:
                            total += 1
                        else:
                            ended = True
                            frame = last
                    else:
                        frame = last
                    last = frame
                    frames.append(torch.from_numpy(transform({"image": cv2.cvtColor(frame, cv2.COLOR_BGR2RGB).astype(np.float32) / 255})["image"]).unsqueeze(0).unsqueeze(0))
                current = torch.cat(frames, dim=1).to(device)
                if previous is not None:
                    current[:, :OVERLAP] = previous[:, KEYFRAMES]
                with torch.inference_mode(), torch.autocast(device_type=device, enabled=device == "cuda", dtype=torch.float16):
                    depth = model(current)
                batch = F.interpolate(depth.float().flatten(0, 1).unsqueeze(1), size=(height, width), mode="bilinear", align_corners=True)[:, 0].cpu().numpy()
                if previous is None:
                    pending = list(batch)
                    references = [batch[i].copy() for i in KEYFRAMES[:align_len]]
                else:
                    a, b = np.concatenate(batch[:align_len]), np.concatenate(references)
                    scale, shift = compute_scale_and_shift(a, b, np.ones_like(a, dtype=bool))
                    if not np.isfinite(scale) or not np.isfinite(shift):
                        raise RuntimeError("深度模型返回了无效的对齐参数。")
                    batch = np.maximum(batch * scale + shift, 0)
                    pending[-INTERP_LEN:] = get_interpolate_frames(pending[-INTERP_LEN:], list(batch[align_len:OVERLAP]))
                    pending.extend(batch[OVERLAP:])
                    references = references[:1] + [batch[i].copy() for i in KEYFRAMES[1:align_len]]
                previous = current
                stable = pending if ended else pending[:-INTERP_LEN]
                count = min(len(stable), total - written)
                for d in stable[:count]:
                    np.asarray(d, dtype=np.float32).tofile(depths)
                written += count
                pending = pending[count:]
                report("processing", min(89, 18 + 71 * written / max(estimated, total)), "正在提取深度 · " + str(written) + " 帧 · " + device.upper())
                if ended:
                    break
            cap.release()
        if written == 0:
            raise RuntimeError("没有生成深度画面。")
        data = np.memmap(raw, dtype=np.float32, mode="r", shape=(written, height, width))
        low, high = float("inf"), float("-inf")
        for frame in data:
            if not np.isfinite(frame).all():
                raise RuntimeError("模型返回了无效的深度值。")
            low, high = min(low, float(frame.min())), max(high, float(frame.max()))
        report("encoding", 92, "正在保存深度视频…")
        encoder = subprocess.Popen([args.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
            "-f", "rawvideo", "-pixel_format", "gray", "-video_size", f"{width}x{height}", "-framerate", str(fps),
            "-i", "pipe:0", "-an", "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", args.output], stdin=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=creationflags)
        try:
            for frame in data:
                encoder.stdin.write(np.clip((frame - low) / max(high - low, 1e-6) * 255, 0, 255).astype(np.uint8).tobytes())
            encoder.stdin.close()
            error = encoder.stderr.read().decode("utf-8", "replace")
            if encoder.wait() != 0:
                raise RuntimeError("保存深度视频失败：" + error[-2000:])
        finally:
            if encoder.poll() is None:
                encoder.kill()
                encoder.wait()
            # NumPy's loop variable still holds a view of the last frame. Close
            # the mapping explicitly before TemporaryDirectory removes it on Windows.
            data._mmap.close()
            del data
    report("encoding", 99, "深度视频已生成，正在校验…")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for name in ["source", "output", "models", "ffmpeg"]:
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--resolution", type=int, choices=[480, 720], required=True)
    try:
        main(parser.parse_args())
    except Exception as error:
        print(str(error), file=sys.stderr, flush=True)
        sys.exit(1)
