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


if __name__ == "__main__":
    unittest.main()
