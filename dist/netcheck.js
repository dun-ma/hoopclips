// Align the backboard again around a candidate and compare the net with its
// resting shape. A miss can cross the same two screen regions as a made shot.
const W = 120,
  H = 105;
function reference(frames) {
  const out = new Uint8Array(W * H),
    sampled = frames.filter((_, i) => i % 3 === 0),
    values = new Uint8Array(sampled.length);
  for (let i = 0; i < out.length; i++) {
    for (let j = 0; j < values.length; j++) values[j] = sampled[j].gray[i];
    values.sort();
    out[i] = values[values.length >> 1];
  }
  return out;
}
function shiftFrame(f, ref) {
  const gray = f.gray;
  let best = Infinity,
    dx = 0,
    dy = 0;
  function cost(x, y) {
    let sum = 0;
    const ix = Math.floor(x),
      iy = Math.floor(y),
      fx = x - ix,
      fy = y - iy;
    for (let row = 7; row < H - 7; row += 4)
      for (let col = 7; col < W - 7; col += 4) {
        if (row > 36 && row < 94 && col > 27 && col < 89) continue;
        const k = (row + iy) * W + col + ix;
        const g =
          (gray[k] * (1 - fx) + gray[k + 1] * fx) * (1 - fy) +
          (gray[k + W] * (1 - fx) + gray[k + W + 1] * fx) * fy;
        sum += Math.min(45, Math.abs(g - ref[row * W + col]));
      }
    if (sum < best) {
      best = sum;
      dx = x;
      dy = y;
    }
  }
  for (let y = -5; y <= 5; y++) for (let x = -5; x <= 5; x++) cost(x, y);
  const xx = dx,
    yy = dy;
  for (let y = yy - 0.6; y <= yy + 0.61; y += 0.3)
    for (let x = xx - 0.6; x <= xx + 0.61; x += 0.3) cost(x, y);
  if (Math.abs(dx) > 4.8 || Math.abs(dy) > 4.8) return null;
  const g = new Uint8Array(W * H),
    mask = new Uint8Array(W * H),
    ix = Math.floor(dx),
    iy = Math.floor(dy),
    fx = dx - ix,
    fy = dy - iy;
  for (let y = 54; y < 87; y++)
    for (let x = 23; x < 98; x++) {
      const i = y * W + x,
        k = (y + iy) * W + x + ix;
      g[i] =
        (gray[k] * (1 - fx) + gray[k + 1] * fx) * (1 - fy) +
        (gray[k + W] * (1 - fx) + gray[k + W + 1] * fx) * fy;
      mask[i] = f.orange[(y + Math.round(dy)) * W + x + Math.round(dx)];
    }
  return { gray: g, orange: mask, t: f.t };
}
function motion(frames, t) {
  if (frames.length < 9) return 0;
  const ref = reference(frames),
    aligned = frames.map((f) => shiftFrame(f, ref)).filter(Boolean);
  if (aligned.length < 9) return 0;
  const base = reference(aligned),
    series = [];
  for (const f of aligned) {
    if (f.t < t - 0.24 || f.t > t + 0.52) continue;
    let net = 0,
      side = 0;
    for (let y = 59; y < 84; y++)
      for (let x = 28; x < 92; x++) {
        if ((x >= 39 && x < 47) || (x >= 74 && x < 81)) continue;
        let ball = false;
        for (let row = y - 2; row <= y + 2 && !ball; row++)
          for (let col = x - 2; col <= x + 2; col++)
            if (f.orange[row * W + col]) {
              ball = true;
              break;
            }
        if (ball) continue;
        const i = y * W + x,
          diff = Math.min(35, Math.max(0, Math.abs(f.gray[i] - base[i]) - 3));
        if (x >= 47 && x < 74) net += diff;
        else side += diff;
      }
    series.push([f.t, net / (27 * 25) - (0.8 * side) / (22 * 25)]);
  }
  let best = 0;
  for (let i = 3; i < series.length; i++)
    if (series[i][0] - series[i - 3][0] < 0.22)
      best = Math.max(
        best,
        series.slice(i - 3, i + 1).reduce((s, v) => s + v[1], 0) / 4,
      );
  return best;
}
export async function confirmEvents(
  events,
  sink,
  trackStart,
  positions,
  rim,
  onProgress,
) {
  const ctx = new OffscreenCanvas(W, H).getContext("2d", {
      willReadFrequently: true,
    }),
    accepted = [];
  for (const [i, event] of events.entries()) {
    onProgress(i, events.length);
    const frames = [];
    for await (const f of sink.canvases(
      Math.max(trackStart, trackStart + event.t - 0.76),
      trackStart + event.t + 1.02,
    )) {
      const t = f.timestamp - trackStart,
        center = positions.get(Math.round(t * 1000));
      if (!center) continue;
      ctx.drawImage(
        f.canvas,
        center[0] - 1.6 * rim,
        center[1] - 1.4 * rim,
        3.2 * rim,
        2.8 * rim,
        0,
        0,
        W,
        H,
      );
      const rgba = ctx.getImageData(0, 0, W, H).data,
        gray = new Uint8Array(W * H),
        orange = new Uint8Array(W * H);
      for (let k = 0; k < gray.length; k++) {
        const r = rgba[4 * k],
          g = rgba[4 * k + 1],
          b = rgba[4 * k + 2];
        gray[k] = 0.299 * r + 0.587 * g + 0.114 * b;
        orange[k] = r - g > 16 && r - b > 20;
      }
      frames.push({ gray, orange, t });
    }
    const mesh = motion(frames, event.t);
    if (mesh >= 4.8) accepted.push({ ...event, mesh });
  }
  return accepted;
}
