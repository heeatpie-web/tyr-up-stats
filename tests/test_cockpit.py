import unittest

from tyr_tracker import cockpit


def game(i, won, damage=1000, tank="Slow", map_name="Divide", duration=240):
    return {"match_id": f"m{i}", "started_at": f"2026-12-{10 + i // 24:02d}T{i % 24:02d}:00:00", "won": won, "map": map_name,
            "tank": tank, "tank_name": "Helio" if tank == "Slow" else tank, "damage": damage, "kills": 1, "blocked": 100,
            "assist": 0, "duration_s": duration, "detail": False, "died_at": None, "left": False}


class Cockpit(unittest.TestCase):
    def test_mid_uses_the_range_while_results_are_unknown(self):
        self.assertEqual(cockpit.mid({"rate": 0.6, "low": 0.5, "high": 0.7}), 0.6)
        self.assertEqual(cockpit.mid({"rate": None, "low": 0.4, "high": 0.8}), 0.6000000000000001)
        self.assertIsNone(cockpit.mid({"rate": None, "low": None, "high": None}))

    def test_trend_rolls_over_the_window_with_bounds(self):
        games = [game(i, i % 2 == 0) for i in range(12)] + [game(12, None)]
        line = cockpit.trend(games)
        self.assertEqual(len(line), 13)
        last = line[-1]  # games 3..12: 4 wins, 5 losses, 1 unknown
        self.assertAlmostEqual(last["low"], 0.4)
        self.assertAlmostEqual(last["high"], 0.5)

    def test_streak_line_signs_runs_and_unknown_breaks_them(self):
        runs = [p["run"] for p in cockpit.streak_line([game(0, True), game(1, True), game(2, None), game(3, False), game(4, False), game(5, True)])]
        self.assertEqual(runs, [1, 2, 0, -1, -2, 1])

    def test_matrix_and_durations(self):
        games = [game(0, True), game(1, False, tank="Ram", map_name="Fields", duration=500), game(2, True, duration=100)]
        m = cockpit.matrix(games)
        self.assertEqual({(c["tank"], c["map"]): c["games"] for c in m["cells"]}, {("Slow", "Divide"): 2, ("Ram", "Fields"): 1})
        self.assertEqual([d["games"] for d in cockpit.durations(games)], [1, 0, 1, 0, 1])

    def test_badges_need_games(self):
        self.assertEqual(cockpit.badges([], [], None), [])
        names = {b["id"] for b in cockpit.badges([game(i, i % 3 != 0, damage=900 + i * 10) for i in range(12)], [], None)}
        self.assertIn("best-win", names)
        self.assertIn("carry", names)


if __name__ == "__main__":
    unittest.main()
