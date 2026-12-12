import {
  Input,
  ALL_FORMATS,
  BlobSource,
  CanvasSink,
} from "./vendor/mediabunny.min.mjs";
import { loadBasketballModel } from "./vendor/inference.js";
import { BoardTracker, PassageDetector } from "./tracker.js";
import { mayHaveCourtScore, pairCourtScores, recoverTimelyScores, verifyCourtRims } from "./court-scores.js";
import { confirmEvents } from "./netcheck.js";
import { Approach, edit } from "./plays.js";
import { detectBroadcastScores } from "./broadcast-score.js";
import { BroadcastShots, combineScoreUpdates, editBroadcast } from "./broadcast-edit.js";
import { measureReactions } from "./broadcast-reactions.js";
import { reviewFinishes } from "./finishes.js";
const update = (message, value) => postMessage({ message, value });
function makePredictor({ ort, session }) {
  const size = 640,
    channel = size * size,
    canvas = new OffscreenCanvas(size, size),
    ctx = canvas.getContext("2d", { willReadFrequently: true });
  return async (frame) => {
    const scale = size / Math.max(frame.width, frame.height),
      sw = Math.round(frame.width * scale),
      sh = Math.round(frame.height * scale);
    ctx.fillStyle = "rgb(114,114,114)";
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(frame, 0, 0, sw, sh);
    const rgba = ctx.getImageData(0, 0, size, size).data,
      tensor = new Float32Array(channel * 3);
    for (let i = 0; i < channel; i++) {
      const j = i * 4;
      tensor[i] = (rgba[j + 2] - 103.53) / 57.375;
      tensor[i + channel] = (rgba[j + 1] - 116.28) / 57.12;
      tensor[i + 2 * channel] = (rgba[j] - 123.675) / 58.395;
    }
    const value = new ort.Tensor("float32", tensor, [1, 3, size, size]);
    let outputs;
    try {
      outputs = await session.run({ [session.inputNames[0]]: value });
      const boxes = outputs.dets.data,
        labels = outputs.labels.data,
        rims = [],
        objects = [];
      for (let i = 0; i < labels.length; i++) {
        const [x0, y0, x1, y1, conf] = boxes.subarray(i * 5, i * 5 + 5),
          rw = x1 - x0;
        if (conf < 0.12) continue;
        const label = Number(labels[i]);
        const box = [x0 / sw, y0 / sh, x1 / sw, y1 / sh];
        objects.push({
          label,
          conf,
          x: (box[0] + box[2]) / 2,
          y: (box[1] + box[3]) / 2,
          box,
        });
        if (
          label === 10 &&
          rw > sw * 0.01 &&
          rw < sw * 0.18 &&
          y1 - y0 < rw * 0.85 &&
          y0 < sh * 0.72
        )
          rims.push({ conf, box: [x0 / sw, y0 / sh, x1 / sw, y1 / sh] });
      }
      return { rims: rims.sort((a, b) => b.conf - a.conf), objects };
    } finally {
      value.dispose();
      if (outputs) Object.values(outputs).forEach((x) => x.dispose());
    }
  };
}
// A distant rim can disappear when the whole court is scaled to the model input.
// Try overlapping views only when the full-frame search has found no hoop.
async function locateInTiles(frame, predict) {
  const w = Math.round(frame.width * 0.64),
    h = Math.round(frame.height * 0.74);
  const tile = new OffscreenCanvas(w, h),
    ctx = tile.getContext("2d");
  let best = null;
  for (const x of [0, frame.width - w]) {
    ctx.drawImage(frame, x, 0, w, h, 0, 0, w, h);
    const { rims } = await predict(tile);
    for (const rim of rims) {
      const [left, top, right, bottom] = rim.box;
      // Discard detections cut in half at the internal tile edge.
      if ((x > 0 && left < 0.01) || (x === 0 && right > 0.99)) continue;
      if (!best || rim.conf > best.conf)
        best = {
          conf: rim.conf,
          box: [
            (x + left * w) / frame.width,
            (top * h) / frame.height,
            (x + right * w) / frame.width,
            (bottom * h) / frame.height,
          ],
        };
    }
  }
  return best;
}
async function verifyRapidBaskets(events, sink, origin, duration, predict) {
  const keep = [];
  for (const event of events) {
    const last = keep.at(-1);
    if (!last || last.team !== event.team || last.points < 2 || event.points < 2 ||
        event.t - last.t > 10.5) {
      keep.push(event);
      continue;
    }
    // Two graphics updates in the same finishing action provide no distinct
    // possession to clip. Ordinary and-one free throws are handled separately.
    if (event.t - last.t < 2.5) continue;
    // The same team must regain possession to make a second field goal.
    // Check the second finish for a shot rather than counting a scoreboard
    // flicker during the close-up after the first.
    const from = Math.max(last.t + 1.5, event.t - 4.6, 0);
    const to = Math.min(duration - 0.05, event.t + 0.3);
    const probes = [];
    for (let t = from; t <= to; t += 0.55) probes.push(origin + t);
    let frames = 0, credibleShot = false;
    for await (const frame of sink.canvasesAtTimestamps(probes)) {
      if (!frame) continue;
      frames++;
      const { objects, rims } = await predict(frame.canvas);
      if (objects.some(o => (o.label === 6 || o.label === 7) && o.conf > 0.25) ||
          rims.some(({ box }) => objects.some(o => o.label === 1 && o.conf > 0.17 &&
            Math.abs(o.x - (box[0] + box[2]) / 2) < 0.10 &&
            Math.abs(o.y - (box[1] + box[3]) / 2) < 0.18))) {
        credibleShot = true;
        break;
      }
    }
    if (credibleShot || frames < 3) keep.push(event);
  }
  return keep;
}

async function rankBroadcast(input, sink, origin, duration, events, frames, getModel) {
  const fieldGoals = events.filter(event => event.points > 1);
  if (fieldGoals.length < 2) return;
  update("正在比较进攻和现场反应…", 0.7);
  // The images and the score strip also work for recordings without sound.
  await measureReactions(input, origin, events).catch(() => {});
  const plays = editBroadcast(events, duration, frames, "all").sort((a, b) => b.score - a.score);
  // Review both twos and threes so a list of deep shots cannot exclude
  // drives, dunks and passes before the model sees the finishes.
  const picks = [2, 3].flatMap(points =>
    plays.filter(play => play.points === points).slice(0, 14)
  ).sort((a, b) => a.goal - b.goal);
  const times = picks.map(play => ({ t: play.goal }));
  const byScore = new Map(events.map(event => [event.scores.join("/"), event]));
  update("正在比较出手距离和进攻移动…", 0.72);
  try {
    const model = await getModel();
    await reviewFinishes(times, sink, makePredictor(model), origin,
      (i, total) => update(`正在比较进攻 · ${i} / ${total}`, 0.72 + 0.05 * i / total),
      { checkAtRim: true });
    for (const [i, play] of picks.entries()) {
      const event = byScore.get(play.scores.join("/"));
      event.finishScore = 0.47 * (times[i].finishScore ?? 0);
    }
  } catch {
    // On devices with limited memory, score, movement and audio still rank
    // plays. Failure to run the additional vision model must not lose a game.
  }
}

async function analyzeCourt({ sink, start, duration, width, height, predict, mode, sourceType, scores, report }) {
  const candidates = [];
  const probes = [0.24, 0.48, 0.09, 0.72, 0.84, 0.36, 0.6, 0.95];
  for (const frac of probes) {
    const t = start + duration * frac;
    report("正在定位篮筐…", 0.14 + 0.015 * candidates.length);
    const f = await sink.getCanvas(t);
    if (!f) continue;
    const rim = (await predict(f.canvas)).rims[0];
    if (!rim) continue;
    candidates.push({ ...rim, t });
    if (candidates.length >= 3) break;
  }
  if (candidates.length === 0) {
    for (const frac of probes) {
      const t = start + duration * frac;
      report("正在放大画面寻找篮筐…", 0.18);
      const f = await sink.getCanvas(t);
      if (!f) continue;
      const rim = await locateInTiles(f.canvas, predict);
      if (rim) candidates.push({ ...rim, t });
      if (candidates.length >= 3) break;
    }
  }
  if (!candidates.length)
    throw Error(sourceType === "auto"
      ? "没读清比分牌，也没找到持续可见的篮筐。转播请选保留比分条的清晰录像；球场录像请拍全篮网。"
      : "画面里没找到篮筐。请选篮筐和篮网清楚可见的单机位录像。");
  const support = (c) =>
    candidates.filter(
      (k) =>
        Math.abs(k.box[1] - c.box[1]) < 0.1 &&
        Math.abs(k.box[2] - k.box[0] - (c.box[2] - c.box[0])) < 0.035,
    ).length + c.conf;
  const winner = candidates.sort((a, b) => support(b) - support(a))[0];
  const sample = await sink.getCanvas(winner.t);
  const tracker = new BoardTracker(sample.canvas, winner.box),
    passage = new PassageDetector(),
    attack = new Approach(width, height);
  const positions = new Map();
  let court = -1,
    lastUpdate = -1,
    lastFrame = -1,
    tracked = 0,
    seen = 0;
  for await (const f of sink.canvases()) {
    const t = f.timestamp - start;
    if (t - lastFrame < 1 / 32) continue;
    lastFrame = t;
    const center = tracker.locate(f.canvas, t);
    seen++;
    if (center) {
      tracked++;
      positions.set(Math.round(t * 1000), center);
    }
    passage.frame(f.canvas, t, center, tracker.rim);
    if (t - court >= 0.23) {
      court = t;
      attack.sample(f.canvas, t, center, tracker.rim);
    }
    if (t - lastUpdate > 0.7) {
      lastUpdate = t;
      report(
        "正在逐帧找进球 · " + format(t) + " / " + format(duration),
        0.2 + (0.4 * t) / duration,
      );
    }
  }
  let events = await confirmEvents(
    passage.events(),
    sink,
    start,
    positions,
    tracker.rim,
    (i, n) => report(`正在复核篮网 · ${i + 1} / ${n}`, 0.6 + (0.07 * i) / n),
  );
  if (scores) {
    const plausible = events.filter(e => scores.some(score => score.t - e.t >= -0.6 && score.t - e.t <= 35));
    const verified = await verifyCourtRims(plausible, sink, start, duration, positions, tracker.rim, predict);
    events = recoverTimelyScores(pairCourtScores(verified, scores), scores);
  }
  if (!events.length)
    throw Error(
      tracked / Math.max(1, seen) < 0.15
        ? "大部分时间都看不清篮筐。请试试镜头更稳的半场录像。"
        : "没有找到球穿过篮网的清晰画面。请换一段含有进球的录像。",
    );
  if (mode !== "all" && events.length > 1) {
    await reviewFinishes(events, sink, predict, start, (i, n) =>
      report(`正在比较进攻回合 · ${i} / ${n}`, 0.67 + (0.1 * i) / n),
    );
  }
  // The renderer takes times relative to the start of the selected file.
  const clips = edit(events, duration, attack.frames, mode);
  return { clips, events: events.length, method: scores ? "court-score" : "court" };
}

async function analyze(file, mode, sourceType = "auto") {
  if (
    typeof VideoDecoder === "undefined" ||
    typeof OffscreenCanvas === "undefined"
  )
    throw Error("这个浏览器无法分析录像。请用新版桌面 Chrome 或 Edge 打开。");
  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });
  let model;
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode()))
      throw Error("浏览器读不了这段视频，请选择 H.264 编码的 MP4 文件。");
    const end = await track.computeDuration(),
      start = await track.getFirstTimestamp();
    const duration = end - start;
    if (!(duration >= 1)) throw Error("录像不足一秒，无法识别回合。");
    const width = await track.getDisplayWidth(),
      height = await track.getDisplayHeight(),
      w = Math.min(width, 854, Math.round((854 * width) / height));
    const getModel = async onProgress => (model ??= await loadBasketballModel({ onProgress }));
    const courtResult = async scores => {
      const sink = new CanvasSink(track, { width: w, poolSize: 1 });
      const report = scores
        ? (message, value) => update(message, 0.67 + 0.13 * value)
        : update;
      const model = await getModel(p => report("正在载入篮球识别模型…", p * 0.13));
      return analyzeCourt({ sink, start, duration, width, height, predict: makePredictor(model),
        mode, sourceType, scores, report });
    };
    if (sourceType !== "court") {
      update("正在寻找转播比分牌…", 0);
      const shots = new BroadcastShots();
      const scoreSink = new CanvasSink(track, { width: Math.min(width, 1280), poolSize: 1 });
      const broadcast = await detectBroadcastScores(
        scoreSink, start, duration,
        fraction => update(
          `正在核对比分 · ${format(duration * fraction)} / ${format(duration)}`,
          0.02 + 0.65 * fraction
        ),
        (canvas, t) => shots.sample(canvas, t),
      );
      if (broadcast) {
        const scores = broadcast.events;
        const explicitHalfCourt = sourceType === "half-court";
        if (explicitHalfCourt || (sourceType === "auto" &&
            mayHaveCourtScore(scores, shots.frames))) {
          update("正在对照比分和篮筐画面…", 0.68);
          try {
            const result = await courtResult(scores.length ? scores : null);
            postMessage(result);
            return;
          } catch (error) {
            if (explicitHalfCourt) throw error;
            // An opening-quarter TV excerpt can also have a low score.
            // Without visual confirmation, retain its standard broadcast path.
          }
        }
        broadcast.events = combineScoreUpdates(scores);
        const hasRapidPair = broadcast.events.some((e, i, list) =>
          i && e.points > 1 && list[i - 1].points > 1 && list[i - 1].team === e.team &&
          e.t - list[i - 1].t <= 10.5);
        if (hasRapidPair) {
          update("正在复核连续得分的出手画面…", 0.69);
          try {
            const predictor = makePredictor(await getModel());
            broadcast.events = await verifyRapidBaskets(broadcast.events, scoreSink, start, duration, predictor);
          } catch {
            // Retain the scoreboard decision if the extra visual check is unavailable.
          }
        }
        if (!broadcast.events.length)
          throw Error("这段转播里没有识别到可信的比分变化。请选含有完整进攻和比分牌的录像。");
        if (mode !== "all") {
          await rankBroadcast(input, scoreSink, start, duration, broadcast.events, shots.frames, getModel);
        }
        const clips = editBroadcast(broadcast.events, duration, shots.frames, mode);
        if (!clips.length)
          throw Error("这段转播只识别到罚球。要保存罚球，请选择「全部进球」。");
        postMessage({ clips, events: broadcast.events.length, method: "broadcast" });
        return;
      }
      if (sourceType === "broadcast")
        throw Error("读不清两队比分。请选择保留直播比分牌的原始转播，或换一个更清晰的版本。");
    }
    postMessage(await courtResult(null));
  } finally {
    if (model) await model.session.release();
    input.dispose();
  }
}
function format(t) {
  return `${Math.floor(t / 60)}:${String(Math.floor(t) % 60).padStart(2, "0")}`;
}
self.onmessage = (e) =>
  analyze(e.data.file, e.data.mode, e.data.sourceType).catch((err) =>
    postMessage({ error: err.message || "处理失败，请换一段录像再试。" }),
  );
