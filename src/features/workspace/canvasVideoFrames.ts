export type VideoFrameKind = "current" | "first" | "last";

export const VIDEO_FRAME_ACTIONS = [
  { kind: "current", label: "截取当前帧" },
  { kind: "first", label: "截取首帧" },
  { kind: "last", label: "截取尾帧" },
] as const;

export function videoFrameName(kind: VideoFrameKind, seconds: number) {
  if (kind === "first") return "首帧";
  if (kind === "last") return "尾帧";
  const ms = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : 0;
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const time = `${String(Math.floor(total / 60) % 60).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
  return "截图 " + (hours ? String(hours).padStart(2, "0") + ":" : "") + time;
}

function waitForVideo(video: HTMLVideoElement, event: "loadeddata" | "seeked", start: () => void, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: unknown) => {
      clearTimeout(timer);
      video.removeEventListener(event, ready);
      video.removeEventListener("error", failed);
      signal.removeEventListener("abort", abort);
      if (error) reject(error); else resolve();
    };
    const ready = () => finish();
    const failed = () => finish(new Error("无法解码此视频，请更换可播放的视频后重试。"));
    const abort = () => finish(signal.reason);
    const timer = window.setTimeout(() => finish(new Error("读取视频帧超时，请确认视频可以播放后重试。")), 10_000);
    video.addEventListener(event, ready, { once: true });
    video.addEventListener("error", failed, { once: true });
    signal.addEventListener("abort", abort, { once: true });
    try { start(); } catch (error) { finish(error); }
  });
}

async function withVideoFrames<T>(src: string, signal: AbortSignal, read: (video: HTMLVideoElement, lastTime: number) => Promise<T>) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.crossOrigin = "anonymous";
  video.preload = "auto";
  try {
    await waitForVideo(video, "loadeddata", () => { video.src = src; }, signal);
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error("无法读取视频时长，请更换视频后重试。");
    return await read(video, Math.max(video.duration - .05, 0));
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
  }
}

/** 独立解码器读取原视频，不暂停或移动画布播放器。 */
export function captureFrame(src: string, kind: VideoFrameKind, currentTime: number, signal: AbortSignal) {
  return withVideoFrames(src, signal, async (video, lastTime) => {
    const target = kind === "first" ? 0 : kind === "last" ? lastTime : Math.max(0, Math.min(lastTime, currentTime));
    if (target !== video.currentTime) await waitForVideo(video, "seeked", () => { video.currentTime = target; }, signal);
    signal.throwIfAborted();
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (!context || !canvas.width || !canvas.height) throw new Error("无法读取视频画面，请确认视频可以播放后重试。");
    context.drawImage(video, 0, 0);
    return canvas;
  });
}

export function captureOpeningFilmstrip(src: string, signal: AbortSignal, count = 11) {
  return withVideoFrames(src, signal, async (video, lastTime) => {
    if (!video.videoWidth || !video.videoHeight) return [];
    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = Math.max(1, Math.round(96 * video.videoHeight / video.videoWidth));
    const context = canvas.getContext("2d");
    if (!context) return [];
    const thumbnails: string[] = [];
    for (let index = 0; index < count; index += 1) {
      signal.throwIfAborted();
      const time = lastTime * index / Math.max(1, count - 1);
      if (Math.abs(time - video.currentTime) > .001) await waitForVideo(video, "seeked", () => { video.currentTime = time; }, signal);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      thumbnails.push(canvas.toDataURL("image/jpeg", .75));
    }
    return thumbnails;
  });
}

export interface RhythmFrame {
  readonly time: number;
  readonly brightness: number;
  readonly saturation: number;
  readonly motion: number;
  readonly cut: boolean;
}

/** Sample the actual edit range for soundtrack cues without touching the playback clock. */
export function sampleVideoRhythm(src: string, from: number, to: number, signal: AbortSignal) {
  return withVideoFrames(src, signal, async (video, lastTime) => {
    if (!video.videoWidth || !video.videoHeight) throw new Error("无法读取视频画面。");
    const width = 48;
    const height = 27;
    const area = width * height;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("无法分析分镜画面。");
    const start = Math.max(0, Math.min(from, lastTime));
    const end = Math.max(start, Math.min(to, lastTime));
    const steps = Math.min(90, Math.max(1, Math.ceil((end - start) / .32)));
    let previous: Uint8ClampedArray | undefined;
    let previousHistogram: Uint16Array | undefined;
    let lastCut = -1;
    const frames: RhythmFrame[] = [];
    for (let index = 0; index <= steps; index++) {
      signal.throwIfAborted();
      const time = start + (end - start) * index / steps;
      if (Math.abs(video.currentTime - time) > .001) await waitForVideo(video, "seeked", () => { video.currentTime = time; }, signal);
      ctx.drawImage(video, 0, 0, width, height);
      const { data } = ctx.getImageData(0, 0, width, height);
      const histogram = new Uint16Array(64);
      let light = 0;
      let color = 0;
      let difference = 0;
      let changed = 0;
      for (let pixel = 0; pixel < data.length; pixel += 4) {
        const red = data[pixel]!;
        const green = data[pixel + 1]!;
        const blue = data[pixel + 2]!;
        light += .2126 * red + .7152 * green + .0722 * blue;
        color += Math.max(red, green, blue) - Math.min(red, green, blue);
        const bucket = (red >> 6) * 16 + (green >> 6) * 4 + (blue >> 6);
        histogram[bucket] = (histogram[bucket] ?? 0) + 1;
        if (previous) {
          const delta = (Math.abs(red - previous[pixel]!) + Math.abs(green - previous[pixel + 1]!) + Math.abs(blue - previous[pixel + 2]!)) / 3;
          difference += delta;
          if (delta > 35) changed++;
        }
      }
      const histogramShift = previousHistogram ? Array.from(histogram).reduce(
        (sum, count, bucket) => sum + Math.abs(count - previousHistogram![bucket]!), 0) / (2 * area) : 0;
      const averageDiff = difference / area;
      const cut = time - lastCut >= .65 && ((histogramShift > .44 && changed / area > .42) || averageDiff > 87);
      if (cut) lastCut = time;
      frames.push({ time: time - from, brightness: light / (area * 255), saturation: color / (area * 255),
        motion: cut ? 0 : Math.min(1, averageDiff / 30 + changed / area * .3), cut });
      previous = data;
      previousHistogram = histogram;
    }
    return frames;
  });
}

type FlatForeground = { readonly x: number; readonly y: number; readonly area: number; readonly background: readonly number[] };

function flatBackgroundForeground(pixels: Uint8ClampedArray, width: number, height: number): FlatForeground | undefined {
  const corners = [0, width - 1, width * (height - 1), width * height - 1];
  const background = [0, 1, 2].map(channel => corners.reduce((sum, pixel) => sum + pixels[4 * pixel + channel]!, 0) / 4);
  const differs = (pixel: number, limit: number) => {
    const offset = pixel * 4;
    return Math.max(Math.abs(pixels[offset]! - background[0]!), Math.abs(pixels[offset + 1]! - background[1]!),
      Math.abs(pixels[offset + 2]! - background[2]!)) > limit;
  };
  if (corners.some(pixel => differs(pixel, 25))) return;
  let foreground = 0, backgroundPixels = 0, x = 0, y = 0;
  for (let pixel = 0; pixel < width * height; pixel++) {
    if (!differs(pixel, 25)) backgroundPixels++;
    if (!differs(pixel, 55)) continue;
    foreground++;
    x += pixel % width;
    y += Math.floor(pixel / width);
  }
  const total = width * height;
  const area = foreground / total;
  if (backgroundPixels < total * .68 || area < .008 || area > .25) return;
  return { x: x / foreground / width, y: y / foreground / height, area, background };
}

function foregroundDirection(from?: FlatForeground, to?: FlatForeground): string {
  if (!from || !to || Math.abs(from.area - to.area) > from.area * .2 ||
    from.background.some((value, index) => Math.abs(value - to.background[index]!) > 20)) return "";
  const dx = to.x - from.x, dy = to.y - from.y;
  if (Math.abs(dx) < .04 && Math.abs(dy) < .04) return "";
  const horizontal = Math.abs(dx) >= Math.max(.04, Math.abs(dy) * .26) ? (dx > 0 ? "向右" : "向左") : "";
  const vertical = Math.abs(dy) >= Math.max(.04, Math.abs(dx) * .26) ? (dy > 0 ? "向下" : "向上") : "";
  return `，背景稳定，前景中心${horizontal}${vertical}（起点 x=${from.x.toFixed(2)}、y=${from.y.toFixed(2)}，终点 x=${to.x.toFixed(2)}、y=${to.y.toFixed(2)}）`;
}

function backgroundShift(previous: Uint8ClampedArray, current: Uint8ClampedArray, width: number, height: number) {
  const reach = 6;
  const compare = (dx: number, dy: number) => {
    const regions = [0, 0, 0];
    for (let y = reach; y < height / 2 - reach; y += 3) {
      for (let x = reach; x < width - reach; x += 3) {
        const from = (y * width + x) * 4;
        const to = ((y + dy) * width + x + dx) * 4;
        const region = Math.min(2, Math.floor(3 * x / width));
        regions[region]! += Math.abs(previous[from]! - current[to]!)
          + Math.abs(previous[from + 1]! - current[to + 1]!) + Math.abs(previous[from + 2]! - current[to + 2]!);
      }
    }
    return regions;
  };
  const original = compare(0, 0);
  const points = Math.ceil((width - reach * 2) / 3) * Math.ceil((height / 2 - reach * 2) / 3);
  const normalError = original.reduce((sum, error) => sum + error, 0);
  if (normalError < points * 5) return "";
  let best = { x: 0, y: 0, error: normalError, regions: original };
  for (let y = -reach; y <= reach; y++) {
    for (let x = -reach; x <= reach; x++) {
      const regions = compare(x, y);
      const error = regions.reduce((sum, part) => sum + part, 0);
      if (error < best.error || (error === best.error && Math.abs(x) + Math.abs(y) < Math.abs(best.x) + Math.abs(best.y))) {
        best = { x, y, error, regions };
      }
    }
  }
  if (best.error > normalError * .4 || best.regions.filter((error, i) => original[i]! > points && error < original[i]! * .6).length < 2) return "";
  const horizontal = Math.abs(best.x) >= Math.max(1, Math.abs(best.y) * .4) ? (best.x < 0 ? "向左" : "向右") : "";
  const vertical = Math.abs(best.y) >= Math.max(1, Math.abs(best.x) * .4) ? (best.y < 0 ? "向上" : "向下") : "";
  return horizontal + vertical;
}

export function captureMotionContactSheet(src: string, signal: AbortSignal, range?: { start: number; end: number }) {
  return withVideoFrames(src, signal, async (video, lastTime) => {
    const canvas = document.createElement("canvas");
    const columns = 3;
    const rows = 3;
    const width = 448;
    const height = Math.min(448, Math.max(112, Math.round(width * video.videoHeight / video.videoWidth)));
    const caption = 32;
    canvas.width = columns * width;
    canvas.height = rows * (height + caption);
    const ctx = canvas.getContext("2d");
    const detector = document.createElement("canvas");
    detector.width = 160;
    detector.height = 90;
    const detectorCtx = detector.getContext("2d", { willReadFrequently: true });
    if (!ctx || !detectorCtx || !video.videoWidth || !video.videoHeight) throw new Error("无法读取视频画面。");
    ctx.fillStyle = "#161616";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "white";
    ctx.font = "20px monospace";
    const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
    const dw = video.videoWidth * scale;
    const dh = video.videoHeight * scale;
    const from = Math.max(0, Math.min(range?.start ?? 0, lastTime));
    const to = Math.max(from, Math.min(range?.end ?? lastTime, lastTime));
    for (let index = 0; index < columns * rows; index += 1) {
      const time = from + (to - from) * index / (columns * rows - 1);
      if (Math.abs(time - video.currentTime) > .001) await waitForVideo(video, "seeked", () => { video.currentTime = time; }, signal);
      signal.throwIfAborted();
      const x = (index % columns) * width;
      const y = Math.floor(index / columns) * (height + caption);
      ctx.drawImage(video, x + (width - dw) / 2, y + (height - dh) / 2, dw, dh);
      ctx.fillText(range ? `${time.toFixed(2)}s` : String(index + 1), x + 10, y + height + 23);
    }

    const steps = Math.min(72, Math.max(1, Math.ceil(lastTime / .2)));
    const sections: { start: number; end: number; changed: boolean; shift: string; from: FlatForeground | undefined; to: FlatForeground | undefined }[] = [];
    let previous: Uint8ClampedArray | undefined;
    let previousForeground: FlatForeground | undefined;
    for (let index = 0; !range && index <= steps; index += 1) {
      const time = lastTime * index / steps;
      if (Math.abs(time - video.currentTime) > .001) await waitForVideo(video, "seeked", () => { video.currentTime = time; }, signal);
      signal.throwIfAborted();
      detectorCtx.drawImage(video, 0, 0, detector.width, detector.height);
      const { data: pixels } = detectorCtx.getImageData(0, 0, detector.width, detector.height);
      const foreground = flatBackgroundForeground(pixels, detector.width, detector.height);
      if (previous) {
        let changed = 0;
        for (let offset = 0; offset < pixels.length; offset += 4) {
          if (Math.max(Math.abs(pixels[offset]! - previous[offset]!), Math.abs(pixels[offset + 1]! - previous[offset + 1]!),
            Math.abs(pixels[offset + 2]! - previous[offset + 2]!)) >= 24) changed += 1;
        }
        const changedVisibly = changed / (detector.width * detector.height) >= .0025;
        const shift = changedVisibly && !foreground ? backgroundShift(previous, pixels, detector.width, detector.height) : "";
        const tail = sections.at(-1);
        if (tail?.changed === changedVisibly && tail.shift === shift) { tail.end = time; tail.to = foreground; }
        else sections.push({ start: (index - 1) * lastTime / steps, end: time, changed: changedVisibly, shift, from: previousForeground, to: foreground });
      }
      previous = pixels;
      previousForeground = foreground;
    }
    const sheet = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => {
      if (blob) resolve(blob); else reject(new Error("无法编码视频时间采样图。"));
    }, "image/jpeg", .88));
    const differences = sections.map((section, index) => {
      const end = index === sections.length - 1 ? video.duration : section.end;
      const evidence = section.shift && section.end - section.start >= 1.9 * lastTime / steps
        ? `，背景不同位置同步${section.shift}平移，核对此处是否为运镜`
        : foregroundDirection(section.from, section.to);
      return `${section.start.toFixed(2)}–${end.toFixed(2)} 秒${section.changed ? "检测到可见变化" + evidence : "帧间接近稳定"}`;
    });
    return { sheet, differences, sampleInterval: range ? (to - from) / (columns * rows - 1) : lastTime / steps,
      duration: video.duration, width: video.videoWidth, height: video.videoHeight };
  });
}
