// All times are seconds from the first frame of the selected file.
// BroadcastShots accepts any canvas size and retains only one tiny image and a
// few numbers per sampled frame. Half-second samples suffice for shot changes.
const W = 64;
const H = 36;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

export class BroadcastShots {
  constructor() {
    this.context = new OffscreenCanvas(W, H).getContext("2d", { willReadFrequently: true });
    this.previous = null;
    this.frames = [];
  }

  sample(canvas, t) {
    const ctx = this.context;
    ctx.drawImage(canvas, 0, 0, W, H);
    const rgba = ctx.getImageData(0, 0, W, H).data;
    const gray = new Uint8Array(W * H);
    const hist = new Uint16Array(64);
    let floorPixels = 0;
    let pixels = 0;
    let floorSamples = 0;
    // Ignore the score strip and top/bottom letterboxing in shot comparisons.
    for (let y = 3; y < 28; y++) {
      for (let x = 2; x < W - 2; x++) {
        const i = y * W + x;
        const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
        gray[i] = (r + 2 * g + b) / 4;
        hist[((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6)]++;
        pixels++;
        if (y < 16) continue;
        floorSamples++;
        // A smooth, warm floor is supporting evidence for a wide live angle.
        if (r > 115 && g > 82 && r >= g && g - b > 5 && r - b > 14 &&
            Math.abs(gray[i] - gray[i - 1]) < 19) floorPixels++;
      }
    }
    const floor = floorPixels / floorSamples;
    let activity = 0, pan = 0, cut = false;
    if (this.previous && t > this.previous.t && t - this.previous.t <= 1.6) {
      const prev = this.previous;
      let histChange = 0;
      for (let k = 0; k < hist.length; k++) histChange += Math.abs(hist[k] - prev.hist[k]);
      histChange /= 2 * pixels;
      // Discount horizontal camera pans when measuring activity. Compare the
      // best alignment with the stationary one to suppress ambiguous shifts.
      const cost = (offset) => {
        let sum = 0, count = 0;
        for (let y = 6; y < 28; y += 2) {
          for (let x = 7; x < W - 7; x += 2) {
            const i = y * W + x;
            sum += Math.min(75, Math.abs(gray[i] - prev.gray[i + offset]));
            count++;
          }
        }
        return sum / count;
      };
      const stationary = cost(0);
      let bestCost = stationary, bestShift = 0;
      for (let dx = -5; dx <= 5; dx++) {
        if (!dx) continue;
        const d = cost(dx);
        if (d < bestCost) { bestCost = d; bestShift = dx; }
      }
      cut = histChange > 0.43 || (histChange > 0.245 && bestCost > 27);
      if (!cut) {
        activity = clamp((bestCost - 4) / 27, 0, 1);
        if (bestCost < stationary * 0.87) pan = Math.abs(bestShift) / 5;
      }
    }
    this.previous = { t, gray, hist };
    this.frames.push({ t, floor, activity, pan, cut });
  }
}

function sliceNear(frames, start, end) {
  let low = 0, high = frames.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (frames[mid].t < start) low = mid + 1;
    else high = mid;
  }
  let stop = low;
  while (stop < frames.length && frames[stop].t <= end) stop++;
  return frames.slice(low, stop);
}

function describeBasket(event, duration, frames) {
  // Graphics normally update *after* the finish and occasionally after cutting
  // to a player's face. Anchor earlier while holding enough tail for fast bugs.
  const afterScore = event.t;
  const unseen = Number.isFinite(event.previousVisibleAt)
    ? clamp(afterScore - event.previousVisibleAt - 0.5, 0, 7) : 0;
  let goal = clamp(afterScore - unseen / 2 - 1.65, 0, duration);
  const freeThrow = event.points === 1;
  const nearby = sliceNear(frames, afterScore - 16, afterScore + 2.8);
  for (let i = 1; i < nearby.length; i++) {
    const f = nearby[i], prev = nearby[i - 1];
    if (f.t < afterScore - 3.3 || f.t > afterScore || !f.cut) continue;
    if (prev.floor > 0.23 && f.floor < prev.floor * 0.55) {
      goal = Math.min(goal, Math.max(0, f.t - 0.85));
    }
  }
  const runUp = nearby.filter(f => f.t >= goal - 9 && f.t < goal && !f.cut);
  const motion = runUp.reduce((s, f) => s + f.activity, 0) / Math.max(1, runUp.length);
  const tracking = runUp.reduce((s, f) => s + f.pan, 0) / Math.max(1, runUp.length);
  let start = Math.max(0, goal - unseen / 2 - (freeThrow ? 3.25 : 6.75 + 2.75 * tracking));
  let end = Math.min(duration, afterScore + (freeThrow ? 0.65 : 0.95));
  for (let i = 1; i < nearby.length; i++) {
    const f = nearby[i], prev = nearby[i - 1];
    if (!f.cut) continue;
    // Begin at the camera's return from a close-up. Allow a cut on the
    // release (common on free throws) to stay *inside* a clip.
    if (f.t > start && f.t < goal - 2.6 && prev.floor < 0.18 && f.floor > 0.26)
      start = f.t;
    if (f.t > goal + 0.8 && f.t < end && f.floor < prev.floor * 0.55)
      end = Math.max(goal + 0.8, f.t - 0.16);
  }
  let score = (event.points === 3 ? 1.0 : 0.6) + 0.70 * motion + 0.85 * tracking;
  if (Number.isFinite(event.reactionStrength)) score += 0.65 * clamp(event.reactionStrength, 0, 1);
  if (Number.isFinite(event.finishScore)) score += clamp(event.finishScore, 0, 4);
  const totals = event.scores;
  if (Array.isArray(totals) && (event.team === 0 || event.team === 1)) {
    const margin = totals[event.team] - totals[1 - event.team];
    if (margin >= 0 && margin - event.points <= 0) score += 0.32;
    if (event.period >= 4 && Number.isFinite(event.clockSeconds) &&
        event.clockSeconds <= 120 && Math.abs(margin) <= 3)
      score += 0.7;
  }
  return { start, end, goal, score, points: event.points, scores: event.scores, team: event.team };
}

// A broadcast may briefly credit two points before the third is posted.
// Keep footage from both updates so a late correction cannot cut off the shot.
export function combineScoreUpdates(events) {
  const combined = [];
  for (const event of events) {
    const prev = combined.at(-1);
    if (prev && prev.points === 2 && event.points === 1 &&
        prev.team === event.team && event.t >= prev.t && event.t - prev.t < 5.6 &&
        prev.scores && event.scores &&
        event.scores[event.team] === prev.scores[event.team] + 1 &&
        event.scores[1 - event.team] === prev.scores[1 - event.team]) {
      combined[combined.length - 1] = { ...event, points: 3, firstUpdate: prev.t };
    } else {
      combined.push(event);
    }
  }
  return combined;
}

function lateLeadBonus(events, i, duration) {
  const current = events[i], first = events[0], last = events.at(-1);
  // Use a whole-game score trajectory. The last basket of an arbitrary excerpt
  // is otherwise indistinguishable from the decisive basket of a real game.
  if (duration < 2700 || !first.scores || Math.max(...first.scores) > 12 ||
      !last.scores || Math.min(...last.scores) < 60 || !current.scores ||
      events.length - i > 6 || current.points < 2) return 0;
  const tm = current.team;
  const margin = current.scores[tm] - current.scores[1 - tm];
  if (margin <= 0 || margin - current.points > 0) return 0;
  const heldLead = events.slice(i + 1).every(e => e.scores && e.scores[tm] > e.scores[1 - tm]);
  return heldLead ? 2.4 : 0.65;
}

export function editBroadcast(events, duration, frames = [], mode = "top10") {
  const sequence = events.filter(e =>
    Number.isFinite(e.t) && e.t >= 0 && e.t <= duration && [1, 2, 3].includes(e.points)
  ).slice().sort((a, b) => a.t - b.t);
  const plays = sequence.map((e, i) => {
    const play = describeBasket(e, duration, frames);
    if (Number.isFinite(e.firstUpdate)) play.start = Math.min(play.start, Math.max(0, e.firstUpdate - 6.5));
    play.score += lateLeadBonus(sequence, i, duration);
    return play;
  });
  // Midpoint only when two makes happen in unusually quick succession.
  // Otherwise give the first play its complete landing/reaction before starting the next.
  for (let i = 1; i < plays.length; i++) {
    const a = plays[i - 1], b = plays[i];
    const split = Math.min(a.end, (a.goal + b.goal) / 2);
    a.end = Math.min(a.end, split);
    b.start = Math.max(b.start, split);
  }
  const usable = plays.filter(p => p.end > p.start);
  if (mode === "all") return usable.map(p => ({ ...p, rank: null }));
  const remaining = usable.filter(p => p.points > 1);
  const selected = [], counts = { 2: 0, 3: 0 };
  const teamCounts = [0, 0], shotCounts = new Map();
  const limit = mode === "featured" ? 6 : 10;
  // Once several plays of the same type have been selected, a different
  // finish of comparable quality earns the next slot. No filler is required.
  const selectionScore = p => {
    const sameShot = shotCounts.get(`${p.team}/${p.points}`) ?? 0;
    return p.score - 0.32 * Math.max(0, counts[p.points] - 2)
      - 0.28 * Math.max(0, sameShot - 1)
      - 0.18 * Math.max(0, (teamCounts[p.team] ?? 0) - 3);
  };
  while (remaining.length && selected.length < limit) {
    remaining.sort((a, b) => selectionScore(b) - selectionScore(a) || a.goal - b.goal);
    const next = remaining.shift();
    selected.push(next);
    counts[next.points]++;
    if (next.team === 0 || next.team === 1) {
      teamCounts[next.team]++;
      const shot = `${next.team}/${next.points}`;
      shotCounts.set(shot, (shotCounts.get(shot) ?? 0) + 1);
    }
  }
  selected.sort((a, b) => b.score - a.score || a.goal - b.goal);
  if (mode === "featured") return selected.sort((a, b) => a.goal - b.goal)
    .map(p => ({ ...p, rank: null }));
  return selected.reverse().map((p, i) => ({ ...p, rank: selected.length - i }));
}
