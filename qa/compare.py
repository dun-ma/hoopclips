"""Compare the worker's all-basket output against manually timed live finishes.

Run with: python3 qa/compare.py WINDOW WORKER-OUTPUT.json
A replay, duplicate, or clip that cuts before the made basket is a false positive.
A points mismatch is reported separately, even if the correct basket is shown.
"""
import json
import sys
from pathlib import Path

window, predicted = sys.argv[1:]
truth = json.loads(Path(__file__).with_name("nba-windows.json").read_text())[window]
clips = json.loads(Path(predicted).read_text()).get("clips", [])
remaining = set(range(len(clips)))
missed, wrong_points = [], []
for goal, points in truth["baskets"]:
    eligible = [i for i in remaining if clips[i]["start"] <= goal <= clips[i]["end"]
                and abs(clips[i]["goal"] - goal) <= 5]
    if not eligible:
        missed.append(goal)
        continue
    match = min(eligible, key=lambda i: abs(clips[i]["goal"] - goal))
    remaining.remove(match)
    if clips[match].get("points") != points:
        wrong_points.append(goal)
print(json.dumps({"actual": len(truth["baskets"]), "hit": len(truth["baskets"]) - len(missed),
                  "missed_at": missed, "false_at": [clips[i]["goal"] for i in sorted(remaining)],
                  "incorrect_points_at": wrong_points}, ensure_ascii=False))
