import { mayHaveCourtScore, pairCourtScores, recoverTimelyScores } from "../dist/court-scores.js";
import test from "node:test";
import assert from "node:assert/strict";
import { combineScoreUpdates, editBroadcast } from "../dist/broadcast-edit.js";

test("a quickly corrected three produces one clip spanning both score updates", () => {
  const events = [
    { t: 30, team: 0, points: 2, scores: [48, 54] },
    { t: 34.2, team: 0, points: 1, scores: [49, 54] },
    { t: 71, team: 1, points: 1, scores: [49, 55] },
  ];
  const made = combineScoreUpdates(events);
  assert.equal(made.length, 2);
  const clips = editBroadcast(made, 90, [], "top10");
  assert.equal(clips.length, 1);
  assert.equal(clips[0].points, 3);
  assert.ok(clips[0].start < 24 && clips[0].end > 34.2);
  assert.deepEqual(clips[0].scores, [49, 54]);
});
test("an ordinary and-one free throw is kept separately in all-baskets mode", () => {
  const events = [
    { t: 20, team: 1, points: 2, scores: [9, 8] },
    { t: 42, team: 1, points: 1, scores: [9, 9] },
  ];
  assert.equal(combineScoreUpdates(events).length, 2);
  assert.deepEqual(editBroadcast(events, 60, [], "all").map(p => p.points), [2, 1]);
  assert.equal(editBroadcast(events, 60, [], "featured").length, 1);
  assert.deepEqual(editBroadcast(events.slice(1), 60, [], "top10"), []);
});
test("countdown exports distinct bounded field goals in descending rank order", () => {
  const events = Array.from({ length: 18 }, (_, i) => ({ t: 3 + i * 5, points: i % 3 + 1 }));
  const clips = editBroadcast(events, 90, [], "top10");
  assert.deepEqual(clips.map(p => p.rank), [10,9,8,7,6,5,4,3,2,1]);
  assert.equal(new Set(clips.map(p => p.goal)).size, 10);
  assert.ok(clips.every(p => p.start >= 0 && p.start <= p.goal && p.end <= 90 && p.end > p.goal));
});


test("a hand-operated score confirms only a distinct visual finish", () => {
  const scores = [
    { t: 35, points: 1, team: 0, scores: [5, 2] },
    { t: 67, points: 1, team: 1, scores: [5, 3] },
  ];
  const finishes = [{ t: 12 }, { t: 48 }, { t: 52 }];
  assert.equal(mayHaveCourtScore(scores, [], 70), true);
  assert.deepEqual(pairCourtScores(finishes, scores).map(e => [e.t, e.points]), [[12, 1]]);
  assert.equal(mayHaveCourtScore([{ ...scores[0], points: 3 }], [], 70), false);
});

test("two score updates cannot reuse the same visual finish", () => {
  const scores = [14, 15].map(t => ({ t, points: 1, scores: [4, 5], team: 1 }));
  assert.equal(pairCourtScores([{ t: 14.4 }], scores).length, 1);
});


test("only a consistent short score delay can recover an obscured finish", () => {
  const scores = [20, 35].map((t, i) => ({ t, points: 1, team: 0, scores: [i + 3, 2] }));
  const match = { ...scores[0], t: 17 };
  assert.deepEqual(recoverTimelyScores([match], scores).map(e => e.t), [17, 32]);
  assert.deepEqual(recoverTimelyScores([{ ...match, t: 8 }], scores).map(e => e.t), [8]);
});
