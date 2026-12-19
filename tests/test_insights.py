import unittest
from datetime import datetime, timedelta

from tyr_tracker import insights


def games(results, start=datetime(2026, 12, 1, 18), gap=10):
    return [{"match_id": str(i), "started_at": (start + timedelta(minutes=gap * i)).isoformat(), "won": w, "damage": 1000, "kills": 1,
             "duration_s": 240, "detail": False} for i, w in enumerate(results)]


class Insights(unittest.TestCase):
    def test_unknown_results_break_streaks(self):
        s = insights.streaks(games([True, True, None, True, False, False]))
        self.assertEqual((s["longest_win"], s["longest_loss"], s["current"], s["current_won"]), (2, 2, 2, False))
        self.assertEqual((s["longest_win_max"], s["longest_loss_max"]), (4, 2))

    def test_tilt_compares_the_game_after_a_loss_with_after_a_win(self):
        t = insights.tilt(games([False, False, True, True, False, True]))
        self.assertEqual((t["after_loss"]["games"], t["after_loss"]["wins"]), (3, 2))
        self.assertEqual((t["after_win"]["games"], t["after_win"]["wins"]), (2, 1))

    def test_a_long_gap_starts_a_new_session(self):
        rows = games([True, False]) + games([True], start=datetime(2026, 12, 2, 18))
        self.assertEqual([s["played"] for s in insights.sessions(rows)], [1, 2])

    def test_unknown_results_yield_honest_ranges_not_known_only_rates(self):
        s = insights.sessions(games([True, None, False, None]))[0]
        self.assertIsNone(s["rate"])
        self.assertEqual((s["games"], s["wins"], s["losses"], s["unknown"]), (4, 1, 1, 2))
        self.assertAlmostEqual(s["low"], 0.25)
        self.assertAlmostEqual(s["high"], 0.75)

        t = insights.tilt(games([True, None, True, False, None, True]))
        self.assertEqual(t["after_win"]["unknown"], 1)
        self.assertIsNone(t["after_win"]["rate"])

        # Findings must skip comparisons when either side contains unknown results.
        o = {"tilt": {"after_win": insights._rate(games([True] * 5 + [None])),
                      "after_loss": insights._rate(games([False] * 5)),
                      "first_three": insights._rate([]), "later": insights._rate([])},
             "squad": {"squad": insights._rate([]), "solo": insights._rate([])},
             "habits": None, "killers": {"killed_by_player": []}, "keystones": []}
        self.assertEqual(insights.findings(o), [])


if __name__ == "__main__":
    unittest.main()
