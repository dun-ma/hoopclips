// Compare each finish to the same possession's own sound level. This cue is
// used only to rank confirmed baskets: music, whistles and commentary alone
// never create an event.
import { AudioSampleSink } from "./vendor/mediabunny.min.mjs";

function quantile(values, fraction) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * fraction)];
}

export async function measureReactions(input, origin, events) {
  const track = await input.getPrimaryAudioTrack();
  if (!track || !(await track.canDecode())) return;
  const sink = new AudioSampleSink(track);
  const options = { format: "f32-planar", planeIndex: 0 };
  for (const event of events) {
    if (event.points === 1) continue;
    const change = origin + event.t, before = [], after = [];
    const windowStart = Math.max(origin, change - 8);
    const windowEnd = change + 1.4;
    for await (const sample of sink.samples(windowStart, windowEnd)) {
      try {
        if (sample.timestamp < windowStart || sample.timestamp > windowEnd) continue;
        const pcm = new Float32Array(sample.numberOfFrames);
        sample.copyTo(pcm, options);
        let power = 0, n = 0;
        for (let i = 0; i < pcm.length; i += 8) {
          power += pcm[i] ** 2;
          n++;
        }
        const db = 10 * Math.log10(1e-9 + power / Math.max(1, n));
        if (sample.timestamp < change - 4) before.push(db);
        if (sample.timestamp > change - 2) after.push(db);
      } finally {
        sample.close();
      }
    }
    if (before.length < 4 || after.length < 4) continue;
    const rise = quantile(after, 0.7) - quantile(before, 0.5);
    event.reactionStrength = Math.min(1, Math.max(0, (rise - 1) / 9));
  }
}
