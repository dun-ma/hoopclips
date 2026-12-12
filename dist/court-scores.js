// One- and two-point half-court games can have a hand-operated score strip.
// Consider visual timing only on uninterrupted, low-scoring footage. Ordinary
// broadcasts still use their existing score and shot-clock pipeline.
export function mayHaveCourtScore(scores, frames) {
  if (!scores.length || !scores.some(e => e.points === 1) ||
      scores.some(e => e.points > 2 || Math.max(...e.scores) > 22)) return false;
  // Commercials can contain dozens of cuts while the actual game stays on one
  // camera. Judge the shooting possessions, including the lead-in to each score.
  const steady = scores.filter(score =>
    !frames.some(f => f.cut && f.t > Math.max(0, score.t - 8) && f.t <= score.t)
  );
  return steady.length >= Math.ceil(scores.length * 0.7);
}

export async function verifyCourtRims(events, sink, origin, duration, positions, rimWidth, predict) {
  const verified = [];
  for (const event of events) {
    let agreements = 0;
    for (const offset of [0, -0.4, 0.4]) {
      const t = event.t + offset;
      if (t < 0 || t >= duration) continue;
      const frame = await sink.getCanvas(origin + t);
      if (!frame) continue;
      const at = Math.round((frame.timestamp - origin) * 1000);
      const center = positions.get(at);
      if (!center) continue;
      const { rims } = await predict(frame.canvas);
      const agrees = rims.some(({ box, conf }) => {
        const width = (box[2] - box[0]) * frame.canvas.width;
        const x = (box[0] + box[2]) * frame.canvas.width / 2;
        const y = (box[1] + box[3]) * frame.canvas.height / 2;
        return conf >= 0.18 && width > rimWidth * 0.5 && width < rimWidth * 2 &&
          Math.hypot(x - center[0], y - center[1]) < rimWidth;
      });
      if (agrees) agreements++;
      if (agreements >= 2) {
        verified.push(event);
        break;
      }
    }
  }
  return verified;
}

export function pairCourtScores(verified, scores) {
  const matched = [];
  let previousUpdate = -Infinity;
  for (const score of scores) {
    const finishes = verified.filter(e => e.t > previousUpdate &&
      e.t >= score.t - 35 && e.t <= score.t + 0.6);
    // A delayed update can follow a miss and a make. If several passages
    // survive the rim check, only a unique passage near the update is usable.
    const timely = finishes.filter(e => e.t >= score.t - 4);
    const choices = finishes.length === 1 ? finishes : timely;
    if (choices.length === 1) {
      const event = choices[0];
      matched.push({ ...event, points: score.points, team: score.team, scores: score.scores });
    }
    previousUpdate = Math.max(score.t + 0.6, previousUpdate);
  }
  return matched;
}

// A score can be legible while the ball or hoop is obscured. When this same
// recording supplies a timely visual reference, use its observed graphic lag
// for the remaining scores. Long or inconsistent delays need visual proof.
export function recoverTimelyScores(matched, scores) {
  const key = event => event.scores.join("/");
  const confirmed = new Map(matched.map(event => [key(event), event]));
  const delays = scores.filter(s => confirmed.has(key(s))).map(s => s.t - confirmed.get(key(s)).t);
  if (!delays.length || delays.some(d => d < -0.6 || d > 6) ||
      Math.max(...delays) - Math.min(...delays) > 3) return matched;
  delays.sort((a, b) => a - b);
  const delay = delays[Math.floor(delays.length / 2)];
  const ordered = scores.map(score => confirmed.get(key(score)) || {
    ...score, t: Math.max(0, score.t - delay), estimated: true,
  });
  // An estimated time must not cross a confirmed finish or merge two plays.
  return ordered.filter((event, i) => !event.estimated ||
    ((!i || ordered[i - 1].t < event.t - 1) &&
    (i === ordered.length - 1 || ordered[i + 1].t > event.t + 1)));
}
