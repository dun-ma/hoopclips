// Compare court frames in backboard coordinates. This separates camera pans from
// movement on the court and requires a continuous track before rewarding travel.
export class Approach {
  constructor(width, height) {
    this.w = 240;
    this.h = Math.round((height / width) * this.w);
    this.ctx = new OffscreenCanvas(this.w, this.h).getContext("2d", {
      willReadFrequently: true,
    });
    this.frames = [];
  }
  sample(frame, t, center, rim) {
    const w = this.w,
      h = this.h,
      scale = w / frame.width;
    if (!center) {
      this.prev = null;
      this.ball = null;
      return;
    }
    this.ctx.drawImage(frame, 0, 0, w, h);
    const data = this.ctx.getImageData(0, 0, w, h).data,
      rx = center[0] * scale,
      ry = center[1] * scale;
    const state = { data, rx, ry },
      prev = this.prev;
    this.prev = state;
    if (!prev) return;
    const dx = Math.round(rx - prev.rx),
      dy = Math.round(ry - prev.ry);
    if (Math.abs(dx) > w * 0.19 || Math.abs(dy) > h * 0.12) {
      this.ball = null;
      return;
    }
    const mask = new Uint8Array(w * h);
    let changed = 0,
      area = 0;
    for (
      let y = Math.max(2, Math.floor(ry - rim * scale), dy);
      y < h * 0.94;
      y++
    )
      for (let x = Math.max(1, dx); x < Math.min(w - 1, w + dx); x++) {
        const i = y * w + x,
          k = 4 * i,
          pk = 4 * (i - dy * w - dx);
        const r = data[k],
          g = data[k + 1],
          b = data[k + 2];
        const change =
          Math.abs(r - prev.data[pk]) +
          Math.abs(g - prev.data[pk + 1]) +
          Math.abs(b - prev.data[pk + 2]);
        area++;
        if (change > 70) changed++;
        if (change > 48 && r - g > 26 && g - b > 3 && r - b > 44 && r > 68)
          mask[i] = 1;
      }
    const candidates = [];
    const ballArea = Math.max(3, Math.pow(rim * scale * 0.37, 2));
    for (let i = 0; i < mask.length; i++)
      if (mask[i]) {
        const points = [i];
        mask[i] = 0;
        let sx = 0,
          sy = 0,
          minx = w,
          maxx = 0,
          miny = h,
          maxy = 0;
        for (let j = 0; j < points.length; j++) {
          const k = points[j],
            x = k % w,
            y = Math.floor(k / w);
          sx += x;
          sy += y;
          minx = Math.min(minx, x);
          maxx = Math.max(maxx, x);
          miny = Math.min(miny, y);
          maxy = Math.max(maxy, y);
          for (const n of [k - 1, k + 1, k - w, k + w])
            if (mask[n]) {
              mask[n] = 0;
              points.push(n);
            }
        }
        const n = points.length,
          bw = maxx - minx + 1,
          bh = maxy - miny + 1;
        if (
          n < 2 ||
          n > ballArea * 2.8 ||
          bw > 3 * bh ||
          bh > 3 * bw ||
          n / (bw * bh) < 0.4
        )
          continue;
        const x = (sx / n - rx) / w,
          y = (sy / n - ry) / w,
          dist = this.ball ? Math.hypot(x - this.ball.x, y - this.ball.y) : 0;
        const quality =
          -Math.abs(Math.log(n / ballArea)) -
          0.65 * Math.abs(Math.log(bw / bh)) -
          2.8 * dist;
        candidates.push({ x, y, quality });
      }
    const ball = candidates.sort((a, b) => b.quality - a.quality)[0];
    this.ball = ball?.quality > -2.2 ? ball : null;
    this.frames.push({ t, move: changed / Math.max(1, area), ball: this.ball });
  }
}
function describe(event, floor, duration, frames) {
  const { t } = event,
    seq = frames.filter(
      (f) => f.t >= Math.max(floor, t - 11) && f.t <= t - 0.25,
    );
  let first = Math.max(floor, t - 4),
    distance = 0,
    crosses = 0,
    motion = 0,
    steps = 0,
    quiet = 0,
    sign = 0;
  for (let i = seq.length - 1; i > 0; i--) {
    const a = seq[i - 1],
      b = seq[i],
      gap = b.t - a.t;
    if (gap > 0.7) break;
    const delta = a.ball && b.ball ? b.ball.x - a.ball.x : 0;
    const travel =
      a.ball && b.ball ? Math.hypot(delta, (b.ball.y - a.ball.y) * 0.7) : 0;
    const linked = travel > 0.014 && travel < gap * 0.95;
    if (!linked && b.move < 0.08) quiet += gap;
    else quiet = 0;
    if (quiet > 1.1 && a.t < t - 3) break;
    if (linked) {
      distance += Math.min(travel, 0.17);
      if (Math.abs(delta) > 0.06) {
        if (sign !== 0 && sign !== Math.sign(delta)) crosses++;
        sign = Math.sign(delta);
      }
    }
    if (linked || b.move > 0.09)
      first = Math.max(floor, Math.min(first, a.t - 0.4));
    motion += Math.min(0.3, b.move);
    steps++;
  }
  return {
    start: first,
    end: Math.min(duration, t + (event.estimated ? 3.5 : 1.6)),
    goal: t,
    ...(event.scores ? { points: event.points, team: event.team, scores: event.scores } : {}),
    score:
      Math.min(distance, 1.5) * 1.3 +
      Math.min(crosses, 3) * 0.18 +
      (2.6 * motion) / Math.max(1, steps) +
      (event.finishScore ?? 0),
  };
}
export function edit(events, duration, frames, mode) {
  const plays = events.map((event, i) => {
    const previous = events[i - 1],
      next = events[i + 1];
    const floor = previous
      ? Math.min(previous.t + 1.6, (previous.t + event.t) / 2)
      : 0;
    const play = describe(event, floor, duration, frames);
    if (next) play.end = Math.min(play.end, (next.t + event.t) / 2);
    return play;
  });
  if (mode === "all")
    return plays.map((p) => ({
      ...p,
      start: Math.max(p.start, p.goal - 6),
      rank: null,
    }));
  const best = plays
    .slice()
    .sort((a, b) => b.score - a.score || a.goal - b.goal)
    .slice(0, mode === "featured" ? 6 : 10);
  if (mode === "featured")
    return best
      .sort((a, b) => a.goal - b.goal)
      .map((p) => ({ ...p, rank: null }));
  return best.reverse().map((p, i) => ({ ...p, rank: best.length - i }));
}
