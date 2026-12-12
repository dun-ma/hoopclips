// Use a few full-frame object detections per make to recover movement that a
// single orange blob can miss, particularly when the ball passes behind a body.
export async function reviewFinishes(
  events,
  sink,
  predict,
  origin,
  onProgress,
  { checkAtRim = false } = {},
) {
  const probes = [];
  for (let i = 0; i < events.length; i++) {
    const earliest = i ? events[i - 1].t + 0.28 : 0;
    const leads = checkAtRim ? [5.4, 3.4, 1.7, 1.05, 0.5, 0, -0.45] : [5.4, 3.4, 1.7, 1.05];
    for (const lead of leads) {
      const t = events[i].t - lead;
      if (t >= earliest) probes.push({ i, t: t + origin, lead });
    }
  }
  probes.sort((a, b) => a.t - b.t);
  const history = events.map(() => ({ handlers: [], shot: 0, aboveRim: 0 }));
  let index = 0;
  for await (const frame of sink.canvasesAtTimestamps(probes.map((p) => p.t))) {
    const { i, lead } = probes[index++];
    onProgress(i + 1, events.length);
    if (!frame) continue;
    const { rims, objects } = await predict(frame.canvas);
    if (!rims.length) continue;
    const rim = (rims[0].box[0] + rims[0].box[2]) / 2;
    const shooters = objects
      .filter((p) => (p.label === 6 || p.label === 7) && p.conf >= 0.18)
      .sort((a, b) => b.conf - a.conf);
    if (checkAtRim && Math.abs(lead) <= 1.05) {
      // Reward an attacker reaching the rim only with the ball also nearby.
      // A close-up of an isolated player cannot supply all three detections.
      for (const hoop of rims.slice(0, 2)) {
        const [l, t, r, b] = hoop.box;
        const cx = (l + r) / 2, cy = (t + b) / 2;
        const rw = Math.max(0.011, r - l);
        const nearbyBall = objects.some(p => p.label === 1 && p.conf > 0.23 &&
          Math.abs(p.x - cx) < 1.8 * rw && Math.abs(p.y - cy) < 2.2 * rw);
        if (!nearbyBall) continue;
        for (const p of objects) {
          if (![4, 5, 6, 7].includes(p.label) || p.conf < 0.3) continue;
          const [x1, y1, x2, y2] = p.box, h = y2 - y1;
          if (h < 0.09 || h > 0.6 || x1 > cx + rw || x2 < cx - rw) continue;
          const reach = (cy - y1) / h;
          if (reach < -0.06 || reach > 0.52) continue;
          history[i].aboveRim = Math.max(history[i].aboveRim,
            Math.min(1, p.conf * 1.6) * Math.min(1, hoop.conf * 2));
        }
      }
    }
    if (lead > 0.6 && lead < 2.2 && shooters.length) {
      const shooter = shooters[0],
        height = shooter.box[3] - shooter.box[1],
        width = shooter.box[2] - shooter.box[0];
      const players = objects.filter(
        (p) =>
          p.label === 4 &&
          p.conf > 0.2 &&
          (Math.abs(p.x - shooter.x) > width * 0.57 ||
            Math.abs(p.box[3] - shooter.box[3]) > height * 0.3),
      );
      const nearest = Math.min(
        Infinity,
        ...players.map((p) =>
          Math.hypot(
            (p.x - shooter.x) / Math.max(width, 0.035),
            (p.box[3] - shooter.box[3]) / Math.max(height, 0.09),
          ),
        ),
      );
      const range = Math.min(1, Math.abs(shooter.x - rim) / 0.38);
      const proximity = Math.max(0, 1 - nearest / 1.8);
      history[i].shot = Math.max(
        history[i].shot,
        (1.7 * range + 1.25 * proximity) * Math.min(1, shooter.conf * 2),
      );
    }
    const balls = objects
      .filter((p) => p.label === 1 && p.conf > 0.16 && p.y > 0.22 && p.y < 0.8)
      .sort((a, b) => b.conf - a.conf);
    const holders = objects
      .filter((p) => p.label === 5 && p.conf >= 0.22)
      .sort((a, b) => b.conf - a.conf);
    if (lead > 0.6 && (balls.length || holders.length))
      history[i].handlers.push({ x: (balls[0] || holders[0]).x - rim, lead });
  }
  for (let i = 0; i < events.length; i++) {
    const { handlers, shot, aboveRim } = history[i];
    let travel = 0;
    for (let j = 1; j < handlers.length; j++)
      if (handlers[j - 1].lead - handlers[j].lead <= 2.3)
        travel += Math.min(0.3, Math.abs(handlers[j].x - handlers[j - 1].x));
    events[i].finishScore = shot + 2.5 * aboveRim + 2.1 * Math.min(0.85, travel);
  }
}
