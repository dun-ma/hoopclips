// Coordinates for the two gates are fractions of the detected rim width.
// Match the backboard outside the net so a moving ball cannot drag the tracker.
function surface(width, height) {
  const canvas = new OffscreenCanvas(width, height);
  return canvas.getContext("2d", { willReadFrequently: true });
}
const luma = (r, g, b) => (77 * r + 150 * g + 29 * b) / 256;
function readGray(ctx, frame) {
  const { width: w, height: h } = ctx.canvas;
  ctx.drawImage(frame, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data,
    out = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < out.length; i++, j += 4)
    out[i] = luma(rgba[j], rgba[j + 1], rgba[j + 2]);
  return out;
}
export class BoardTracker {
  constructor(frame, box) {
    const [x0, y0, x1, y1] = box;
    this.rim = (x1 - x0) * frame.width;
    const scale = Math.min(1, 16 / this.rim);
    this.ctx = surface(
      Math.round(frame.width * scale),
      Math.round(frame.height * scale),
    );
    this.w = this.ctx.canvas.width;
    this.h = this.ctx.canvas.height;
    const x = Math.round(((x0 + x1) * this.w) / 2),
      y = Math.round(((y0 + y1) * this.h) / 2);
    const rw = (x1 - x0) * this.w,
      pic = readGray(this.ctx, frame);
    this.dx = Math.ceil(rw * 1.25);
    this.top = Math.ceil(rw * 1.85);
    this.bottom = Math.ceil(rw * 0.43);
    this.anchors = [];
    for (let dy = -this.top; dy <= this.bottom; dy += 3)
      for (let dx = -this.dx; dx <= this.dx; dx += 3) {
        if (y + dy < 0 || y + dy >= this.h || x + dx < 0 || x + dx >= this.w)
          continue;
        if (dy > -0.35 * rw && Math.abs(dx) < rw * 0.75) continue;
        this.anchors.push([dy * this.w + dx, pic[(y + dy) * this.w + x + dx]]);
      }
    const mean =
      this.anchors.reduce((a, p) => a + p[1], 0) / this.anchors.length;
    this.power = 0;
    for (const p of this.anchors) {
      p[1] -= mean;
      this.power += p[1] * p[1];
    }
    this.last = null;
    this.lastSearch = -1;
  }
  locate(frame, time) {
    if (!this.last && time - this.lastSearch < 0.17) return null;
    const pic = readGray(this.ctx, frame),
      w = this.w,
      h = this.h,
      anchors = this.anchors;
    const score = (x, y) => {
      const base = y * w + x;
      let sum = 0,
        sq = 0,
        cross = 0;
      for (let i = 0; i < anchors.length; i++) {
        const [k, c] = anchors[i],
          v = pic[base + k];
        sum += v;
        sq += v * v;
        cross += v * c;
      }
      return (
        cross /
        Math.sqrt(Math.max(1, this.power * (sq - (sum * sum) / anchors.length)))
      );
    };
    let best = -1,
      bx = 0,
      by = 0;
    const search = (x0, y0, x1, y1, step) => {
      for (
        let y = Math.max(this.top, y0);
        y <= Math.min(h - this.bottom - 1, y1);
        y += step
      ) {
        for (
          let x = Math.max(this.dx, x0);
          x <= Math.min(w - this.dx - 1, x1);
          x += step
        ) {
          const s = score(x, y);
          if (s > best) {
            best = s;
            bx = x;
            by = y;
          }
        }
      }
    };
    if (this.last) {
      const [x, y] = this.last;
      search(x - 6, y - 4, x + 6, y + 4, 2);
    }
    if (best < 0.57) {
      this.lastSearch = time;
      search(0, 0, w, h, 4);
    }
    const xx = bx,
      yy = by;
    search(xx - 3, yy - 3, xx + 3, yy + 3, 1);
    if (best < 0.55) {
      this.last = null;
      return null;
    }
    this.last = [bx, by];
    return [(bx * frame.width) / w, (by * frame.height) / h];
  }
}
const PW = 80,
  PH = 70;
function gate(mask, x0, y0, x1, y1) {
  let max = 0;
  for (let y = y0; y <= y1 - 3; y++)
    for (let x = x0; x <= x1 - 4; x++) {
      let n = 0;
      for (let dy = 0; dy < 4; dy++) {
        const i = (y + dy) * PW + x;
        n += mask[i] + mask[i + 1] + mask[i + 2] + mask[i + 3] + mask[i + 4];
      }
      if (n > max) max = n;
    }
  return max;
}
export class PassageDetector {
  constructor() {
    this.ctx = surface(PW, PH);
    this.scores = [];
    this.lastAbove = -10;
    this.bg = null;
    this.pending = [];
  }
  frame(frame, t, center, width) {
    if (!center) {
      this.bg = null;
      this.lastAbove = -10;
      return;
    }
    this.ctx.drawImage(
      frame,
      center[0] - 1.6 * width,
      center[1] - 1.4 * width,
      3.2 * width,
      2.8 * width,
      0,
      0,
      PW,
      PH,
    );
    const rgb = this.ctx.getImageData(0, 0, PW, PH).data;
    const fresh = !this.bg;
    if (fresh) {
      this.bg = new Float32Array(PW * PH);
      this.gray = new Float32Array(PW * PH);
    }
    const mask = new Uint8Array(PW * PH);
    let net = 0,
      side = 0;
    for (let i = 0; i < mask.length; i++) {
      const j = i * 4,
        r = rgb[j],
        g = rgb[j + 1],
        b = rgb[j + 2],
        c = r - g,
        gray = luma(r, g, b);
      const orange = c > 16 && r - b > 16;
      if (fresh) {
        this.bg[i] = c;
        this.gray[i] = gray;
      } else {
        mask[i] = orange && c - this.bg[i] > 14 ? 1 : 0;
        const y = Math.floor(i / PW),
          x = i % PW;
        if (y >= 39 && y < 56 && !orange) {
          const diff = Math.min(
            35,
            Math.max(0, Math.abs(gray - this.gray[i]) - 3),
          );
          if (x >= 31 && x < 50) net += diff;
          if ((x >= 19 && x < 26) || (x >= 54 && x < 61)) side += diff;
        }
        this.bg[i] += 0.035 * (c - this.bg[i]);
        this.gray[i] += 0.04 * (gray - this.gray[i]);
      }
    }
    const motion = net / (17 * 19) - (0.85 * side) / (17 * 14);
    const a = gate(mask, 23, 14, 58, 32),
      b = gate(mask, 27, 37, 53, 51);
    this.scores.push([t, motion]);
    if (b >= 3 && t - this.lastAbove >= 0.038 && t - this.lastAbove < 0.5)
      this.pending.push([t, b]);
    if (a >= 6 && t - this.lastAbove > 0.08) this.lastAbove = t;
  }
  events() {
    const groups = [];
    for (const item of this.pending) {
      const group = groups.at(-1);
      if (!group || item[0] - group.at(-1)[0] > 0.48) groups.push([item]);
      else group.push(item);
    }
    const out = [];
    let cursor = 0;
    for (const group of groups) {
      const max = Math.max(...group.map((p) => p[1])),
        [t] = group.find((p) => p[1] >= max * 0.8);
      while (cursor < this.scores.length && this.scores[cursor][0] < t - 0.16)
        cursor++;
      let end = cursor;
      while (end < this.scores.length && this.scores[end][0] <= t + 0.48) end++;
      const near = this.scores.slice(cursor, end);
      let best = 0;
      for (let i = 2; i < near.length; i++)
        if (near[i][0] - near[i - 2][0] < 0.18)
          best = Math.max(
            best,
            (near[i][1] + near[i - 1][1] + near[i - 2][1]) / 3,
          );
      if (best >= 4.9) out.push({ t, mesh: best });
    }
    const unique = [];
    for (const e of out.sort((a, b) => b.mesh - a.mesh))
      if (unique.every((p) => Math.abs(p.t - e.t) > 1)) unique.push(e);
    return unique.sort((a, b) => a.t - b.t);
  }
}
