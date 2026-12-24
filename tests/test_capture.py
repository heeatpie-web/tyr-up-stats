"""Base captures: whose progress a zone's points are, and that 100 decides the match."""
import unittest

from tyr_tracker.extract import captured_by


def zones(*rows):
    return {"objectives": {"capture": [{"team": team, **({"points": points} if points else {})} for team, points in rows]}}


class Captures(unittest.TestCase):
    def test_the_other_team_wins_when_a_base_reaches_100(self):
        self.assertEqual(captured_by(zones((1, [[10, 5], [40, 100]]))), 0)
        self.assertEqual(captured_by(zones((1, [[10, 76]]), (None, [[12, 40], [30, 100]]))), 1)   # no team sent: team 0

    def test_anything_less_decides_nothing(self):
        for t in (None, {}, {"objectives": {}}, zones((1, None)), zones((None, [[5, 99], [8, 0]]))):
            self.assertIsNone(captured_by(t))


if __name__ == "__main__":
    unittest.main()
