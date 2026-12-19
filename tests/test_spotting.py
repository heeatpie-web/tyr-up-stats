"""Spotting and assists: bonus awards, hit chains, disables and the cross-match figures.
All names and numbers here are made up."""
import unittest

from tyr_tracker import insights, spotting, tips


def series(*points):
    """[(t, {column: running total})] from (t, column, value)."""
    out, totals = [], {}
    for t, column, value in points:
        totals[column] = value
        out.append((t, dict(totals)))
    return out


def match():
    players = [{"name": n, "team": t, "track": [(t, x, 0) for t in range(0, 101)]}
               for n, t, x in (("Ann", 0, 0), ("Bo", 0, 5000), ("Cy", 1, 20000), ("Di", 1, 90000))]
    lines = {"Cy": {"spotted": [[10.0, 30.0]], "disabled": {"track": [[20.8, 25.0]]}},
             "Di": {"spotted": [[50.0, 60.0]]}}
    return {"players": players, "duration_s": 100, "deaths": [],
            "telemetry": {"timelines": lines, "player_events": {"Cy": {"spotted_s": 20.0, "spotted_count": 1}}}}


class Collect(unittest.TestCase):
    def setUp(self):
        stats = {
            "Ann": series((10.8, "assist", 100), (21.0, "assist", 250)),   # bonus, then a share of Bo's hit
            "Bo": series((20.5, "damage", 300)),
            "Cy": series((20.5, "damage_taken", 300)),
        }
        self.found = spotting.collect(stats, match())

    def test_bonus_goes_to_the_spot(self):
        spot = next(s for s in self.found["spots"] if s["target"] == "Cy")
        self.assertEqual(spot["spotters"], ["Ann"])
        self.assertEqual(self.found["players"]["Ann"]["spot_bonus"], 100)
        self.assertEqual(self.found["players"]["Ann"]["spots"], 1)
        self.assertEqual(self.found["players"]["Ann"]["first_spot_t"], 10.0)

    def test_damage_share_makes_a_chain(self):
        chain, = self.found["chains"]
        self.assertEqual((chain["attacker"], chain["victim"], chain["amount"]), ("Bo", "Cy", 300))
        self.assertEqual(chain["spotters"], [{"name": "Ann", "credit": 150}])
        self.assertEqual(self.found["players"]["Ann"]["damage_assist"], 150)
        self.assertEqual(self.found["players"]["Ann"]["assist"], 250)

    def test_likely_spotter_only_within_vision_range(self):
        far = next(s for s in self.found["spots"] if s["target"] == "Di")
        self.assertEqual(far["spotters"], [])
        self.assertIsNone(far["likely"])  # Bo is 850 m away, past 400 m

    def test_likely_spotter_when_close(self):
        m = match()
        m["telemetry"]["timelines"]["Cy"]["spotted"] = [[40.0, 45.0]]
        found = spotting.collect({"Bo": series((1.0, "damage", 1))}, m)
        spot = next(s for s in found["spots"] if s["target"] == "Cy")
        self.assertEqual((spot["likely"], spot["dist_m"]), ("Bo", 150))

    def test_disable_names_the_attacker(self):
        d, = self.found["disables"]
        self.assertEqual((d["kind"], d["victim"], d["by"], d["spotted"]), ("track", "Cy", "Bo", True))

    def test_team_counts_and_blind(self):
        self.assertEqual(self.found["team_spotted"]["0"][:3], [[10.0, 1], [30.0, 0], [50.0, 1]])
        self.assertEqual(self.found["team_spotted"]["1"], [])
        self.assertEqual(sorted(self.found["blind"]), ["Ann", "Bo"])
        self.assertTrue(self.found["estimated"])

    def test_nothing_known_is_empty(self):
        self.assertEqual(spotting.collect({}, {"players": [], "telemetry": {}}), {})


class Cross(unittest.TestCase):
    def test_metrics_need_a_minute(self):
        self.assertIsNone(insights.spotting_metrics({}, 0, "Ann", 500, 30)["assist_pm"])

    def test_metrics(self):
        got = insights.spotting_metrics({"Ann": {"spots": 3, "assisted_damage": 600, "first_spot_t": 40}}, 30, "Ann", 300, 120)
        self.assertEqual(got, {"assist_pm": 150, "spots_pm": 1.5, "first_spot_s": 10, "assisted_dmg_pm": 300})

    def test_unknown_scoreboard_stays_unknown(self):
        self.assertIsNone(insights.spotting_metrics({}, 0, "Ann", None, 120)["assist_pm"])

    def test_tip_needs_a_gap_to_winners(self):
        def metric(you):
            return {"key": "assist_pm", "shown": True, "thin": False, "scope": "Ram",
                    "winners": {"n": 20, "mid": 300, "low": 200, "high": 400}, "losers": {"n": 20, "mid": 100},
                    "you": {"n": 8, "mid": you}}
        self.assertIn("Spotting", tips.spotting_tip({"by_tank": [], "overall": [metric(120)]})["text"])
        self.assertIsNone(tips.spotting_tip({"by_tank": [], "overall": [metric(250)]}))


if __name__ == "__main__":
    unittest.main()
