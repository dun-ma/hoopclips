let WEIGHTS;
let layers;
function predictWord(pixels) {
  if (!layers)
    layers = WEIGHTS.map((parts) =>
      parts.map(([w, h, s, q, b]) => ({
        w,
        h,
        b,
        weights: Float32Array.from(
          new Int8Array(
            Uint8Array.from(atob(q), (c) => c.charCodeAt(0)).buffer,
          ),
          (v) => v * s,
        ),
      })),
    );
  const outputs = [];
  for (const model of layers) {
    let x = pixels;
    for (let k = 0; k < model.length; k++) {
      const { w, h, b, weights } = model[k],
        y = new Float32Array(h);
      for (let i = 0; i < h; i++) {
        let v = b[i];
        const offset = i * w;
        for (let j = 0; j < w; j++) v += weights[offset + j] * x[j];
        y[i] = k === model.length - 1 ? v : Math.max(v, 0);
      }
      x = y;
    }
    outputs.push(x);
  }
  const x = outputs[0].map((v, i) => v * 0.45 + outputs[1][i] * 0.55);
  const preds = [];
  for (const [lo, hi] of [
    [0, 2],
    [2, 13],
    [13, 23],
  ]) {
    let top = lo,
      sc = 0;
    for (let i = lo + 1; i < hi; i++) if (x[i] > x[top]) top = i;
    for (let i = lo; i < hi; i++) sc += Math.exp(x[i] - x[top]);
    preds.push([top - lo, 1 / sc]);
  }
  if (preds[0][0] && preds[1][0] === 10) return null;
  return [
    preds[0][0] * 100 + (preds[1][0] % 10) * 10 + preds[2][0],
    Math.min(...preds.map((e) => e[1])),
  ];
}

function wholeScore(frame, anchor) {
  const lum = frame.rawLum ?? frame.lum,
    H = anchor.h,
    w = frame.w;
  const region = {
    x: Math.max(0, Math.floor(anchor.cx - 3.1 * H)),
    y: Math.max(frame.firstRow, Math.floor(anchor.y - 0.12 * H)),
    endX: Math.min(w, Math.ceil(anchor.cx + 3.1 * H)),
    endY: Math.min(frame.h, Math.ceil(anchor.y + 1.13 * H)),
  };
  const tensor = new Float32Array(32 * 16);
  const get = (x, y) => {
    const v = lum[(y - frame.firstRow) * w + x];
    return anchor.invert ? 255 - v : v;
  };
  const distribution = [];
  for (let y = region.y; y < region.endY; y += 2)
    for (let x = region.x; x < region.endX; x += 2)
      distribution.push(get(x, y));
  distribution.sort((a, b) => a - b);
  const dark = distribution[Math.floor(distribution.length * 0.15)],
    bright = distribution[Math.floor(distribution.length * 0.92)];
  if (bright - dark < 83) return null;
  const cut = dark + (bright - dark) * 0.63;
  // Find glyph runs on their common baseline, keeping the spaces within a score.
  const ranges = [];
  let b = null;
  for (let x = region.x; x <= region.endX; x++) {
    let count = 0;
    if (x < region.endX)
      for (let y = region.y; y < region.endY; y++) if (get(x, y) > cut) count++;
    if (count >= Math.max(2, H * 0.14)) {
      if (!b) b = { x, end: x };
      else if (x - b.end > H * 0.45) {
        ranges.push(b);
        b = { x, end: x };
      }
      b.end = x;
    }
  }
  if (b) ranges.push(b);
  const boxes = [];
  for (const r of ranges) {
    if (r.x <= region.x + 1 || r.end >= region.endX - 2) continue;
    const width = r.end - r.x + 1;
    if (width > H * 4.8 || width < H * 0.15) continue;
    let top = region.endY,
      bottom = region.y;
    for (let y = region.y; y < region.endY; y++) {
      let n = 0;
      for (let x = r.x; x <= r.end; x++) if (get(x, y) > cut) n++;
      if (n < Math.max(2, width * 0.12)) continue;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    const h = bottom - top + 1;
    const box = {
      x: r.x,
      y: top,
      w: width,
      h,
      cx: (r.x + r.end + 1) / 2,
      cy: top + h / 2,
    };
    if (!samePoint(anchor, box, H) || Math.abs(h - H) > H * 0.31) continue;
    boxes.push(box);
  }
  boxes.sort((a, b) => Math.abs(a.cx - anchor.cx) - Math.abs(b.cx - anchor.cx));
  if (!boxes.length) return null;
  const g = boxes[0];
  const intensities = [];
  for (let y = g.y; y < g.y + g.h; y++)
    for (let x = g.x; x < g.x + g.w; x++) intensities.push(get(x, y));
  intensities.sort((a, b) => a - b);
  const black = dark,
    white = intensities[Math.floor(intensities.length * 0.975)];

  for (let j = 0; j < 16; j++)
    for (let i = 0; i < 32; i++) {
      const xx =
          g.x + Math.min(g.w - 1, Math.max(0, ((i + 0.5) * g.w) / 32 - 0.5)),
        yy = g.y + Math.min(g.h - 1, Math.max(0, ((j + 0.5) * g.h) / 16 - 0.5));
      const x0 = Math.floor(xx),
        y0 = Math.floor(yy),
        dx = xx - x0,
        dy = yy - y0;
      const v =
        (1 - dy) * ((1 - dx) * get(x0, y0) + dx * get(x0 + 1, y0)) +
        dy * ((1 - dx) * get(x0, y0 + 1) + dx * get(x0 + 1, y0 + 1));
      tensor[j * 32 + i] = Math.max(
        0,
        Math.min(1, (v - black) / (white - black)),
      );
    }
  return predictWord(tensor);
}

// Find score digits that remain in the same place across independent scenes.
// Reading both teams together prevents a jersey number, replay or score animation
// from becoming a made basket on its own.
const TW = 9,
  TH = 14,
  CELLS = TW * TH;
let alphabet;
function glyphMask(data, stride, x, y, w, h, test) {
  const mask = new Uint8Array(CELLS);
  for (let j = 0; j < TH; j++)
    for (let i = 0; i < TW; i++) {
      const yy = y + Math.min(h - 1, Math.floor(((j + 0.5) * h) / TH));
      const xx = x + Math.min(w - 1, Math.floor(((i + 0.5) * w) / TW));
      mask[j * TW + i] = test(data[yy * stride + xx]) ? 1 : 0;
    }
  return mask;
}

// The enclosed spaces separate compressed score fonts where 8, 9 and 6
// have almost identical outer silhouettes. Their vertical positions distinguish
// a loop above the midline from one below it.
function enclosedLoops(mask) {
  const seen = new Uint8Array(CELLS),
    stack = new Int16Array(CELLS),
    loops = [];
  for (let seed = 0; seed < CELLS; seed++) {
    if (mask[seed] || seen[seed]) continue;
    let top = 1,
      area = 0,
      ys = 0,
      touches = false;
    stack[0] = seed;
    seen[seed] = 1;
    while (top) {
      const p = stack[--top],
        x = p % TW,
        y = (p - x) / TW;
      area++;
      ys += y + 0.5;
      if (!x || x === TW - 1 || !y || y === TH - 1) touches = true;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx,
            yy = y + dy,
            k = yy * TW + xx;
          if (xx < 0 || xx >= TW || yy < 0 || yy >= TH || mask[k] || seen[k])
            continue;
          seen[k] = 1;
          stack[top++] = k;
        }
    }
    if (!touches && area >= 2) loops.push(ys / (area * TH));
  }
  return loops.sort((a, b) => a - b);
}

function makeAlphabet() {
  const canvas = new OffscreenCanvas(80, 80),
    ctx = canvas.getContext("2d", { willReadFrequently: true });
  const templates = [];
  for (const [font, weight] of [
    ["Arial", 700],
    ["Arial", 900],
    ["Arial Black", 900],
    ["Arial Narrow", 700],
    ["Impact", 400],
    ["Verdana", 700],
    ["Georgia", 700],
    ["Times New Roman", 700],
    ["Arial", 400],
    ["monospace", 700],
  ]) {
    for (const digit of "0123456789") {
      ctx.clearRect(0, 0, 80, 80);
      ctx.font = weight + ' 52px "' + font + '"';
      ctx.fillStyle = "#fff";
      ctx.fillText(digit, 3, 60);
      const rgba = ctx.getImageData(0, 0, 80, 80).data,
        pixels = new Uint8Array(6400);
      let l = 79,
        r = 0,
        t = 79,
        b = 0;
      for (let p = 0; p < pixels.length; p++) {
        if ((pixels[p] = rgba[4 * p + 3]) <= 110) continue;
        const x = p % 80,
          y = Math.floor(p / 80);
        l = Math.min(x, l);
        r = Math.max(x, r);
        t = Math.min(y, t);
        b = Math.max(y, b);
      }
      const w = r - l + 1,
        h = b - t + 1;
      const mask = glyphMask(pixels, 80, l, t, w, h, (v) => v > 110);
      templates.push({
        digit: Number(digit),
        mask,
        loops: enclosedLoops(mask),
        aspect: w / h,
        heavy: font === "Arial Black",
      });
    }
  }
  return templates;
}

let scaled;
function luminance(canvas, anchors = [], sharpen = false) {
  if (canvas.width !== 960) {
    const h = Math.round((canvas.height * 960) / canvas.width);
    if (!scaled || scaled.height !== h) scaled = new OffscreenCanvas(960, h);
    scaled
      .getContext("2d", { willReadFrequently: true })
      .drawImage(canvas, 0, 0, 960, h);
    canvas = scaled;
  }
  const { width: w, height: h } = canvas;
  const firstRow = anchors.length
    ? Math.max(0, Math.floor(Math.min(...anchors.map((n) => n.y - n.h))))
    : 0;
  const lastRow = anchors.length
    ? Math.min(h, Math.ceil(Math.max(...anchors.map((n) => n.y + 2 * n.h))))
    : h;
  const rgb = canvas
    .getContext("2d", { willReadFrequently: true })
    .getImageData(0, firstRow, w, lastRow - firstRow).data;
  const lum = new Uint8Array(w * (lastRow - firstRow));
  for (let p = 0; p < lum.length; p++)
    lum[p] =
      (54 * rgb[4 * p] + 183 * rgb[4 * p + 1] + 19 * rgb[4 * p + 2]) >> 8;
  if (sharpen) {
    const enhanced = lum.slice();
    const dx = 3,
      dy = 2 * w;
    for (let p = dy + dx; p < lum.length - dy - dx; p++) {
      const smooth =
        (lum[p - dx] + lum[p + dx] + lum[p - dy] + lum[p + dy]) * 0.25;
      enhanced[p] = Math.max(
        0,
        Math.min(255, lum[p] + 1.8 * (lum[p] - smooth)),
      );
    }
    return { w, h, lum: enhanced, rawLum: lum, firstRow };
  }
  return { w, h, lum, firstRow };
}

function classify(frame, box, cut, invert) {
  alphabet ||= makeAlphabet();
  const { x, y, w, h } = box;
  const mask = glyphMask(
    frame.lum,
    frame.w,
    x,
    y - frame.firstRow,
    w,
    h,
    invert ? (v) => v < cut : (v) => v > cut,
  );
  let best = Infinity,
    other = Infinity,
    digit = 0;
  const byDigit = new Float32Array(10).fill(Infinity);
  const loops = enclosedLoops(mask);
  const wide = w / h > 0.95;
  for (const t of alphabet) {
    if (t.heavy && !wide) continue;
    let n = 0;
    for (let i = 0; i < CELLS; i++) n += mask[i] ^ t.mask[i];
    let structure = 0.12 * Math.abs(loops.length - t.loops.length);
    if (loops.length === t.loops.length)
      for (let j = 0; j < loops.length; j++)
        structure += Math.abs(loops[j] - t.loops[j]) * 0.26;
    const d =
      structure +
      n / CELLS +
      Math.min(
        0.13,
        (wide ? 0.07 : 0.11) * Math.abs(Math.log(w / h / t.aspect)),
      );
    if (d < byDigit[t.digit]) byDigit[t.digit] = d;
  }
  for (let i = 0; i < 10; i++) {
    const d = byDigit[i];
    if (d < best) {
      other = best;
      best = d;
      digit = i;
    } else if (d < other) other = d;
  }
  return { digit, distance: best, margin: other - best };
}

function components(frame, area, cut, invert) {
  const { w: stride, lum } = frame;
  const x0 = Math.max(0, Math.floor(area.x)),
    y0 = Math.max(0, Math.floor(area.y));
  const x1 = Math.min(frame.w, Math.ceil(area.x + area.w)),
    y1 = Math.min(frame.h, Math.ceil(area.y + area.h));
  const w = x1 - x0,
    h = y1 - y0,
    map = new Uint8Array(w * h),
    stack = new Int32Array(w * h);
  const hmin = Math.max(7, Math.floor(frame.h * 0.01)),
    hmax = Math.min(66, frame.h * 0.067);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = lum[(y + y0 - frame.firstRow) * stride + x + x0];
      map[y * w + x] = invert ? v < cut : v > cut;
    }
  const boxes = [];
  for (let seed = 0; seed < map.length; seed++) {
    if (!map[seed]) continue;
    let top = 1,
      area = 0,
      l = w,
      t = h,
      r = 0,
      b = 0;
    stack[0] = seed;
    map[seed] = 0;
    while (top) {
      const p = stack[--top],
        x = p % w,
        y = (p - x) / w;
      l = Math.min(l, x);
      r = Math.max(r, x);
      t = Math.min(t, y);
      b = Math.max(b, y);
      area++;
      if (x > 0 && map[p - 1]) {
        map[p - 1] = 0;
        stack[top++] = p - 1;
      }
      if (x + 1 < w && map[p + 1]) {
        map[p + 1] = 0;
        stack[top++] = p + 1;
      }
      if (y > 0 && map[p - w]) {
        map[p - w] = 0;
        stack[top++] = p - w;
      }
      if (y + 1 < h && map[p + w]) {
        map[p + w] = 0;
        stack[top++] = p + w;
      }
    }
    const bw = r - l + 1,
      bh = b - t + 1,
      fill = area / (bw * bh);
    if (
      bh < hmin ||
      bh > hmax ||
      bw < 2 ||
      bw > bh * (frame.rawLum ? 3.5 : 1.65) ||
      fill < 0.23 ||
      fill > 0.92 ||
      l === 0 ||
      r === w - 1 ||
      b === h - 1 ||
      t === 0
    )
      continue;
    const box = { x: l + x0, y: t + y0, w: bw, h: bh };
    const id = classify(frame, box, cut, invert);
    boxes.push({ ...box, ...id });
  }
  return boxes;
}

function readNumbers(frame, area, cut, invert) {
  const boxes = components(frame, area, cut, invert).sort((a, b) => a.x - b.x);
  const used = new Set(),
    list = [];
  for (const b of boxes) {
    if (used.has(b)) continue;
    const group = [b];
    used.add(b);
    let prev = b;
    for (const nxt of boxes) {
      const gap = nxt.x - (prev.x + prev.w);
      if (gap > prev.h * 0.52) break;
      if (
        used.has(nxt) ||
        gap < -0.05 * prev.h ||
        Math.abs(nxt.y - prev.y) > prev.h * 0.23 ||
        Math.abs(nxt.h - prev.h) > prev.h * 0.28
      )
        continue;
      group.push(nxt);
      used.add(nxt);
      prev = nxt;
    }
    if (
      group.length > 3 ||
      group.some(
        (g) => g.distance > (frame.rawLum && g.w > g.h * 1.05 ? 0.47 : 0.37),
      )
    )
      continue;
    const value = Number(group.map((g) => g.digit).join(""));
    if (value > 199 || (group.length > 1 && group[0].digit === 0)) continue;
    const edge = prev.x + prev.w,
      conf =
        group.reduce(
          (s, g) => s + 1 - g.distance + Math.min(0.08, g.margin),
          0,
        ) / group.length;
    const y = Math.min(...group.map((g) => g.y)),
      h = Math.max(...group.map((g) => g.y + g.h)) - y;
    list.push({
      x: b.x,
      y,
      w: edge - b.x,
      h,
      cx: (edge + b.x) / 2,
      cy: y + h / 2,
      value,
      conf,
      len: group.length,
      cut,
      invert,
    });
  }
  return list;
}

function pairCandidates(frame) {
  const out = [];
  for (const area of [
    { x: 0, y: frame.h * 0.62, w: frame.w, h: frame.h * 0.365 },
    { x: 0, y: frame.h * 0.015, w: frame.w, h: frame.h * 0.2 },
  ]) {
    const nums = [
      ...readNumbers(frame, area, 80, true),
      ...readNumbers(frame, area, 169, false),
    ];
    for (let i = 0; i < nums.length; i++)
      for (let j = i + 1; j < nums.length; j++) {
        const a = nums[i],
          b = nums[j],
          h = (a.h + b.h) / 2;
        // Blurred digits can touch. Keep a wide connected blob as a position
        // proposal in the archival pass; whole-field OCR checks its value later.
        const weak = (n) =>
          n.conf < (frame.rawLum && n.w > n.h && n.len === 1 ? 0.59 : 0.74);
        if (weak(a) || weak(b) || Math.abs(a.h - b.h) > h * 0.22) continue;
        let u = a,
          v = b;
        const dx = Math.abs(a.cx - b.cx),
          dy = Math.abs(a.cy - b.cy);
        const row = dy < h * 0.22 && dx > h * 2.1 && dx < frame.w * 0.45;
        const col = dx < h * 0.65 && dy > h * 0.95 && dy < h * 4;
        if (!row && !col) continue;
        if (row ? a.cx > b.cx : a.cy > b.cy) {
          u = b;
          v = a;
        }
        out.push({ a: u, b: v, h, score: (a.conf + b.conf) / 2 });
      }
  }
  return out;
}

function samePoint(a, b, h) {
  if (Math.abs(a.cy - b.cy) >= h * 0.27) return false;
  if (Math.abs(a.cx - b.cx) < h * 0.55) return true;
  // Alignment is set by the broadcaster. A score that grows from one
  // digit to two (or three) can move by more than half a glyph width.
  return (
    Math.abs(a.w - b.w) > h * 0.18 &&
    (Math.abs(a.x - b.x) < h * 0.28 ||
      Math.abs(a.x + a.w - b.x - b.w) < h * 0.28)
  );
}
function matching(c, v) {
  return (
    c.a.invert === v.a.invert &&
    c.b.invert === v.b.invert &&
    Math.abs(c.h - v.h) < v.h * 0.3 &&
    samePoint(c.a, v.a, v.h) &&
    samePoint(c.b, v.b, v.h)
  );
}
function accumulated(c) {
  const nums = c.samples;
  let coherent = 0,
    changes = 0;
  for (let i = 1; i < nums.length; i++) {
    const da = nums[i].a.value - nums[i - 1].a.value,
      db = nums[i].b.value - nums[i - 1].b.value;
    if (da >= 0 && db >= 0 && da + db <= 20) coherent++;
    if (da + db > 0 && da >= 0 && db >= 0 && da + db <= 7) changes++;
  }
  return (
    (c.total / c.samples.length - 0.67) * 1.9 +
    Math.min(12, c.samples.length) * 0.076 +
    (coherent * 0.335) / Math.max(1, nums.length - 1) +
    Math.min(2, changes) * 0.12 +
    Math.min(0.12, c.h * 0.006) +
    Math.min(
      0.1,
      (nums.reduce((n, v) => n + (v.a.len > 1 && v.b.len > 1), 0) /
        nums.length) *
        0.1,
    )
  );
}

async function locate(sink, start, duration, fallback = false) {
  const probes = fallback ? 55 : 17;
  const times = [
    ...new Set([
      0.35,
      1.6,
      3.2,
      5,
      8,
      ...Array.from(
        { length: probes },
        (_, i) => (duration * (i + 0.35)) / probes,
      ),
    ]),
  ]
    .filter((t) => t < duration - 0.015)
    .sort((a, b) => a - b);
  const clusters = [];
  let idx = -1;
  for await (const item of sink.canvasesAtTimestamps(
    times.map((t) => start + t),
  )) {
    idx++;
    if (!item) continue;
    const pairs = pairCandidates(luminance(item.canvas, [], fallback));
    for (const v of pairs) {
      let c = clusters.find((c) => matching(c, v));
      if (!c) {
        c = { ...v, total: 0, samples: [], last: -1 };
        clusters.push(c);
      }
      if (c.last === idx) continue;
      c.last = idx;
      c.samples.push(v);
      c.total += v.score;
    }
  }
  const eligible = clusters.filter(
    (c) => c.samples.length >= Math.max(3, Math.min(5, times.length * 0.3)),
  );
  eligible.sort((a, b) => accumulated(b) - accumulated(a));
  if (!fallback && !eligible.length && duration > 25)
    return locate(sink, start, duration, true);
  return eligible.map((c) => {
    const poses = [c];
    if (fallback)
      for (const other of clusters) {
        if (other === c || other.samples.length < 2 || poses.length >= 4)
          continue;
        const h = c.h,
          dy = other.a.cy - c.a.cy;
        if (
          Math.abs(dy) < h * 1.7 ||
          Math.abs(dy) > h * 12 ||
          Math.abs(other.h - h) > h * 0.36 ||
          Math.abs(other.a.cx - c.a.cx) > h * 0.55 ||
          Math.abs(other.b.cx - c.b.cx) > h * 0.55 ||
          Math.abs(other.b.cy - c.b.cy - dy) > h * 0.6 ||
          other.a.invert !== c.a.invert ||
          other.b.invert !== c.b.invert
        )
          continue;
        poses.push(other);
      }
    return { ...c, poses, fallback };
  });
}

function readAt(frame, anchor) {
  if (frame.rawLum) {
    const pred = wholeScore(frame, anchor);
    if (pred && pred[1] > 0.57) return [pred[0], pred[1]];
  }
  const h = anchor.h,
    area = {
      x: anchor.x - 3.7 * h,
      y: anchor.y - 0.55 * h,
      w: anchor.w + 7.4 * h,
      h: 2.1 * h,
    };
  const votes = new Map();
  for (const cut of anchor.invert ? [70, 90, 110] : [169, 150, 190, 130]) {
    for (const n of readNumbers(frame, area, cut, anchor.invert)) {
      if (!samePoint(anchor, n, h) || Math.abs(n.h - h) > h * 0.31) continue;
      const weight = Math.max(0, n.conf - 0.63);
      votes.set(n.value, (votes.get(n.value) || 0) + weight);
    }
  }
  return [...votes].sort((a, b) => b[1] - a[1])[0] || null;
}

function stamp(frame, box) {
  const src = frame.rawLum ?? frame.lum,
    sig = new Uint8Array(24 * 9),
    width = box.w + 1.45 * box.h;
  let i = 0;
  for (let j = 0; j < 9; j++) {
    const y = Math.max(
      frame.firstRow,
      Math.min(frame.h - 1, Math.floor(box.y + ((j + 0.5) * box.h) / 9)),
    );
    for (let x = 0; x < 24; x++) {
      const xx = Math.max(
        0,
        Math.min(
          frame.w - 1,
          Math.floor(box.cx + ((x + 0.5) / 24 - 0.5) * width),
        ),
      );
      sig[i++] = src[(y - frame.firstRow) * frame.w + xx];
    }
  }
  return sig;
}

// OCR can flicker before the TV operator actually changes a digit. Compare
// the score glyph across a short window and subtract changes shared by the
// other team's row (such as a fade, cut, ticker slide or replay wipe).
function contrastAt(reads, j, name) {
  const a = reads[j - 3][name],
    b = reads[j - 2][name],
    c = reads[j - 1][name],
    d = reads[j][name],
    e = reads[j + 1][name],
    f = reads[j + 2][name];
  const histogram = new Uint16Array(256);
  for (let k = 0; k < a.length; k++) {
    const left =
      a[k] +
      b[k] +
      c[k] -
      Math.min(a[k], b[k], c[k]) -
      Math.max(a[k], b[k], c[k]);
    const right =
      d[k] +
      e[k] +
      f[k] -
      Math.min(d[k], e[k], f[k]) -
      Math.max(d[k], e[k], f[k]);
    histogram[Math.abs(right - left)]++;
  }
  let count = 0,
    sum = 0;
  const limit = Math.ceil(a.length * 0.16);
  for (let v = 255; v >= 0 && count < limit; v--) {
    const n = Math.min(limit - count, histogram[v]);
    count += n;
    sum += n * v;
  }
  return sum / count;
}
function verifyTransition(reads, prev, now, end) {
  const side = now.a !== prev.a ? "a" : "b",
    stampKey = side === "a" ? "sa" : "sb",
    otherKey = side === "a" ? "sb" : "sa";
  let best = null;
  let lo = 0,
    hi = reads.length;
  const start = Math.max(prev.t, now.t - 8);
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (reads[mid].t < start) lo = mid + 1;
    else hi = mid;
  }
  for (let j = Math.max(3, lo); j < reads.length - 2; j++) {
    const here = reads[j];
    if (here.t > Math.min(end, now.last, now.t + 170)) break;
    if (here.t - reads[j - 1].t > 1.5 || reads[j + 2].t - reads[j - 3].t > 4.5)
      continue;
    let old = 0,
      nxt = 0,
      samePose = true;
    for (let k = j - 3; k < j + 3; k++) {
      if (reads[k].pose !== here.pose) samePose = false;
      if (k < j && reads[k][side] === prev[side]) old++;
      if (k >= j && reads[k][side] === now[side]) nxt++;
    }
    if (old < 1 || nxt < 2 || !samePose) continue;
    const motion = contrastAt(reads, j, stampKey),
      shared = contrastAt(reads, j, otherKey);
    const evidence =
      motion -
      Math.min(shared, motion) * 0.68 -
      0.006 * Math.abs(here.t - now.t);
    if (!best || evidence > best.evidence)
      best = { t: here.t, last: reads[j - 1].t, evidence };
  }
  return best?.evidence >= 12 ? best : null;
}

function transitions(reads) {
  // A temporary 16 -> 19 -> 16 OCR flicker (or operator correction) cannot
  // advance the final score. Choose a monotone path supported by observations
  // on both sides, then place only single-team changes across a short gap.
  const best = new Map();
  let winner = null;
  for (const rd of reads) {
    const key = rd.a * 200 + rd.b,
      same = best.get(key);
    let state = same
      ? {
          ...same,
          support: same.support + 1,
          last: rd.t,
          weight: same.weight + 1,
        }
      : {
          a: rd.a,
          b: rd.b,
          t: rd.t,
          last: rd.t,
          support: 1,
          weight: 1,
          prev: null,
        };
    for (const prev of best.values()) {
      const da = rd.a - prev.a,
        db = rd.b - prev.b;
      if ((da === 0 && db === 0) || da < 0 || db < 0 || prev.support < 2)
        continue;
      const adjacent = (da === 0 || db === 0) && da + db <= 3;
      // Permit re-anchoring after an unobserved sequence. Never emit the
      // accumulated points as if they had all happened at the new timestamp.
      if (!adjacent && (rd.t - prev.last < 4 || da + db > 50)) continue;
      const weight = prev.weight + 1 - (adjacent ? 2.1 : 5.2);
      if (weight > state.weight)
        state = { ...rd, last: rd.t, support: 1, weight, prev };
    }
    best.set(key, state);
    if (!winner || state.weight > winner.weight) winner = state;
  }
  const path = [];
  for (let state = winner; state; state = state.prev) path.push(state);
  path.reverse();
  const events = [];
  for (let i = 1; i < path.length; i++) {
    const prev = path[i - 1],
      now = path[i],
      da = now.a - prev.a,
      db = now.b - prev.b;
    if (now.support < 3 || now.t - prev.last > 8 || (da && db) || da + db > 3)
      continue;
    const verified = verifyTransition(
      reads,
      prev,
      now,
      path[i + 1]?.t ?? Infinity,
    );
    events.push({
      t: verified?.t ?? now.t,
      team: da ? 0 : 1,
      points: da || db,
      scores: [now.a, now.b],
      previousVisibleAt: verified?.last ?? prev.last,
    });
  }
  const explained =
    path.reduce((n, state) => n + state.support, 0) / Math.max(1, reads.length);
  return { events, explained };
}

export async function detectBroadcastScores(
  sink,
  start,
  duration,
  onProgress = () => {},
  onSample = null,
) {
  onProgress(0);
  const options = await locate(sink, start, duration);
  if (!options.length) return null;
  if (options[0].fallback && !WEIGHTS)
    WEIGHTS = (await import("./broadcast-digit-weights.js")).default;
  const strongest = accumulated(options[0]);
  // Keep competing score pairs until we have seen them through game action.
  // The quarter, shot clock and game clock can initially look like scores.
  const candidates = options
    .filter((c) => accumulated(c) >= strongest - 0.58)
    .slice(0, 5);
  const anchors = [];
  function anchorIndex(n) {
    const idx = anchors.findIndex(
      (a) => a.invert === n.invert && samePoint(a, n, n.h),
    );
    if (idx >= 0) return idx;
    anchors.push(n);
    return anchors.length - 1;
  }
  const layouts = candidates.map((c) => ({
    c,
    poses: c.poses.map((pair) => [anchorIndex(pair.a), anchorIndex(pair.b)]),
    reads: [],
  }));
  const step = 0.42;
  const times = Array.from(
    { length: Math.ceil(duration / step) },
    (_, i) => start + i * step,
  );
  let count = 0;
  for await (const f of sink.canvasesAtTimestamps(times)) {
    const t = count++ * step;
    if (!f) continue;
    if (onSample) onSample(f.canvas, t);
    const frame = luminance(f.canvas, anchors, options[0].fallback);
    const values = anchors.map((n) => readAt(frame, n));
    const stamps = [];
    for (const l of layouts) {
      let best = null;
      for (const [left, right] of l.poses) {
        const a = values[left],
          b = values[right];
        if (!a || !b || a[1] <= 0.31 || b[1] <= 0.31) continue;
        const confidence = Math.min(a[1], b[1]);
        if (!best || confidence > best.confidence) {
          stamps[left] ??= stamp(frame, anchors[left]);
          stamps[right] ??= stamp(frame, anchors[right]);
          best = {
            a: a[0],
            b: b[0],
            t,
            confidence,
            pose: left + "," + right,
            sa: stamps[left],
            sb: stamps[right],
          };
        }
      }
      if (best) l.reads.push(best);
    }
    if (count % 12 === 0) onProgress(count / times.length);
  }
  const results = [];
  for (const layout of layouts) {
    const coverage = layout.reads.length / times.length;
    if (coverage < 0.095) continue;
    const { events, explained } = transitions(layout.reads);
    if (explained < 0.53) continue;
    const teamChanges = new Set(events.map((e) => e.team)).size;
    // A score paired with the quarter marker can also be monotone. Paired
    // numbers in the same typographic style and with similar digit sizes
    // are better anchors, even when only one team scores in the clip.
    const styles = layout.c.samples.map(({ a, b }) => {
      const charWidthRatio = a.w / a.len / (b.w / b.len);
      const heightRatio = a.h / b.h;
      return Math.exp(
        -Math.abs(Math.log(charWidthRatio)) * 0.8 -
          Math.abs(Math.log(heightRatio)) * 2,
      );
    });
    const style = styles.reduce((sum, v) => sum + v, 0) / styles.length;
    const plausible =
      layout.reads.filter(
        (r) => Math.min(r.a, r.b) > 4 || Math.max(r.a, r.b) < 11,
      ).length / layout.reads.length;
    const score =
      accumulated(layout.c) +
      0.9 * explained +
      0.2 * coverage +
      0.25 * teamChanges +
      0.36 * style +
      0.22 * plausible;
    results.push({ score, events, coverage });
  }
  results.sort((a, b) => b.score - a.score);
  if (!results.length) return null;
  const { events, coverage } = results[0];
  return { events, coverage };
}
