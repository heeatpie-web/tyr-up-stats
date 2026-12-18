import unittest

from tyr_tracker import briefing, tips, tanks


class TipsTest(unittest.TestCase):
    def test_every_tank_in_the_game_has_tips(self):
        for codename in tanks.DISPLAY:
            with self.subTest(tank=codename):
                self.assertTrue(tips.for_tank(codename))

    def test_tips_only_name_real_tanks(self):
        self.assertLessEqual(set(tips.TIPS), set(tanks.DISPLAY))

    def test_unknown_tank_has_none(self):
        self.assertEqual(tips.for_tank("NoSuchTank"), [])


class MatchSquaresTest(unittest.TestCase):
    def test_damage_is_split_by_square_and_third(self):
        fit = {"size": 10000, "x": 0.5, "y": 0.5}
        found = {"duration_s": 90, "players": [
            {"name": "me", "me": True, "track": [[0, 0, 0], [30, 0, 0], [60, 0, 0], [90, 0, 0]]},
            {"name": "foe", "me": False, "track": []}],
            "review": {"hits": [
                {"t": 10, "source": "me", "victim": "foe", "amount": 100, "from": [0, 0], "x": 4000, "y": 4000},
                {"t": 80, "source": "foe", "victim": "me", "amount": 50, "from": None, "x": 0, "y": 0}]}}
        out = briefing.match_squares(found, fit)
        self.assertEqual(out["thirds"], [{"dealt": 100, "taken": 0}, {"dealt": 0, "taken": 0}, {"dealt": 0, "taken": 50}])
        self.assertEqual(out["squares"][0]["square"], "F6")
        self.assertEqual((out["squares"][0]["dealt"], out["squares"][0]["taken"]), (100, 50))

    def test_no_review_for_a_match_you_were_not_in(self):
        self.assertIsNone(briefing.match_squares({"players": [], "duration_s": 1, "review": {"hits": []}}, None))



class BuildPickTest(unittest.TestCase):
    def test_needs_enough_results(self):
        self.assertIsNone(briefing._smoothed_record({"games": 3, "unknown": 1, "wins": 2}))
        score, known = briefing._smoothed_record({"games": 4, "unknown": 1, "wins": 3})
        self.assertEqual((round(score, 2), known), (0.8, 3))



class ByKeystoneTest(unittest.TestCase):
    def rows(self, *items):
        return [{"id": i, "tank": t, "source": s, "detail": {"keystone": k}} for i, t, s, k in items]

    def test_only_one_own_build_with_that_talent(self):
        from tyr_tracker import builds
        rows = self.rows((1, "Slow", "your Tyr loadout screen", "Slow.Talent026"),
                         (2, "Slow", "your Tyr loadout screen", "Slow.Talent027"),
                         (3, "Slow", "your Tyr loadout screen", "Slow.Talent027"),
                         (4, "Slow", "Tyr Discord: x", "Slow.Talent026"))
        self.assertEqual(builds.by_keystone(rows, "Slow", "Slow.Talent026"), 1)  # Discord builds don't count
        self.assertIsNone(builds.by_keystone(rows, "Slow", "Slow.Talent027"))   # two fit: not certain
        self.assertIsNone(builds.by_keystone(rows, "Slow", None))
        self.assertIsNone(builds.by_keystone(rows, "Ram", "Slow.Talent026"))


if __name__ == "__main__":
    unittest.main()
