import type { ClipEdit } from "../../lib/videoClipEditing";

export function clipOverlap(left: ClipEdit, right: ClipEdit): number {
  if (!left.transition) return 0;
  const duration = Math.min(left.transition.seconds, (left.end - left.start) / 2, (right.end - right.start) / 2);
  return Number.isFinite(duration) ? Math.max(0, duration) : 0;
}

export function clipTimelineLayout(clips: readonly ClipEdit[]) {
  let cursor = 0;
  return clips.map((clip, index) => {
    const start = cursor;
    const end = start + Math.max(0, clip.end - clip.start || 0);
    const next = clips[index + 1];
    const overlap = next ? clipOverlap(clip, next) : 0;
    cursor = end - overlap;
    return { clip, index, start, end, overlap };
  });
}

/** Clips of the same type share a lane when their times do not overlap. */
export function clipTimeLanes<T>(items: readonly T[], range: (item: T) => readonly [start: number, end: number]): T[][] {
  const lanes: { end: number; items: T[] }[] = [];
  const ordered = items.map(item => ({ item, range: range(item) })).sort((a, b) => a.range[0] - b.range[0]);
  for (const { item, range: [start, end] } of ordered) {
    const free = lanes.find(lane => lane.end <= start + 0.001);
    if (free) {
      free.items.push(item);
      free.end = end;
    } else {
      lanes.push({ end, items: [item] });
    }
  }
  return lanes.map(lane => lane.items);
}
