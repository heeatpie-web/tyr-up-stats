"""Who dealt each hit from the running damage totals, and the Damage page's sums."""
import unittest

from tyr_tracker import deepdive, review
from tests.test_cockpit import game


def tank(name, team, x, health, code=None):
    return {"name": name, "team": team, "tank": code or name.title(), "track": [[t, x, 0] for t in range(61)], "health": health}


def match(players, dealt=(), taken=(), deaths=(), **telemetry):
    return {"players": players, "deaths": list(deaths), "duration_s": 60, "telemetry": {"damage_log": {"dealt": [list(d) for d in dealt], "taken": [list(d) for d in taken]}, **telemetry}}


def ram_cue(t, who):
    return {"ev": [[t, 0, 0]], "tags": ["CommanderAbilities.Ram"], "players": [who]}


class Attribution(unittest.TestCase):
    def setUp(self):
        self.me = tank("me", 0, 0, [[0, 1000], [20, 421]])
        self.near, self.far = tank("near", 1, 3000, [[0, 1000]]), tank("far", 1, 40_000, [[0, 1000]])

    def hit(self, m, victim="me"):
        return next(h for h in review.review(m, "me")["hits"] if h["victim"] == victim)

    def test_a_total_that_rose_by_the_same_amount_beats_the_nearest_enemy(self):
        h = self.hit(match([self.me, self.near, self.far], dealt=[(20.5, "far", 579)]))
        self.assertEqual((h["source"], h["proof"], h["range"]), ("far", "total", 40_000))

    def test_without_totals_it_stays_a_guess(self):
        h = self.hit(match([self.me, self.near, self.far]))
        self.assertEqual((h["source"], h["proof"]), ("near", "near"))

    def test_two_players_who_both_fit_are_only_likely(self):
        h = self.hit(match([self.me, self.near, self.far], dealt=[(20.5, "far", 579), (20.4, "near", 579)]))
        self.assertEqual((h["source"], h["proof"]), ("near", "likely"))

    def test_a_stuck_missile_hurts_when_it_goes_off_and_counts_for_its_owner(self):
        self.me["health"] = [[0, 1000], [20, 850]]
        stuck = {"t": 8, "end": 19.9, "x": 0, "y": 0, "on": "me", "popped": True, "owner": "far"}
        shell = {"t": 19, "end": 20, "x0": 3000, "y0": 0, "x1": 0, "y1": 0, "by": "near"}
        h = self.hit(match([self.me, self.near, self.far], gloms=[stuck], shots=[shell]))
        self.assertEqual((h.get("how"), h["source"], h["proof"], h["range"]), ("missile", "far", "likely", 40_000))
        for change in ({"popped": False}, {"end": 12}, {"end": None}):   # still stuck, or gone long before
            self.assertNotEqual(self.hit(match([self.me, self.near, self.far], gloms=[{**stuck, **change}])).get("how"), "missile")

    def test_other_damage_beside_a_missile_going_off_is_not_the_missile(self):
        stuck = {"t": 8, "end": 19.9, "x": 0, "y": 0, "on": "me", "popped": True, "owner": "far"}
        self.assertNotIn("how", self.hit(match([self.me, self.near, self.far], gloms=[stuck])))   # 579 lost

    def test_a_ram_is_named_from_its_cue_and_the_distance(self):
        maul = tank("maul", 1, 900, [[0, 1000]], "Ram")
        close = self.hit(match([self.me, maul], dealt=[(20.5, "maul", 579)], cue_log=ram_cue(19.0, "maul")))
        self.assertEqual((close["source"], close.get("how")), ("maul", "ram"))
        shell = self.hit(match([self.me, maul], dealt=[(20.5, "maul", 579)], cue_log=ram_cue(5.0, "maul")))
        self.assertIsNone(shell.get("how"))   # the ram was over long before

    def test_damage_to_a_tank_out_of_sight_is_added(self):
        hidden = tank("hidden", 1, 9000, [[0, 1000]])   # its health bar never moved in the replay
        h = self.hit(match([tank("me", 0, 0, [[0, 1000]]), hidden], dealt=[(30.2, "me", 145)], taken=[(30.3, "hidden", 145)]), "hidden")
        self.assertEqual((h["source"], h["amount"], h["unseen"]), ("me", 145, True))

    def test_damage_no_victim_fits_is_counted_apart(self):
        r = review.review(match([tank("me", 0, 0, [[0, 1000]]), self.near], dealt=[(30.2, "me", 145)]), "me")
        self.assertEqual([(u["source"], u["amount"]) for u in r["unplaced_damage"]], [("me", 145)])


class Length(unittest.TestCase):
    def test_no_verdict_when_the_halves_overlap(self):
        self.assertIsNone(deepdive.length([game(i, i % 2 == 0, duration=100 + i * 10) for i in range(40)])["verdict"])

    def test_verdict_needs_a_gap_that_unknown_results_cannot_close(self):
        rows = [game(i, i < 30, duration=100 + i * 5) for i in range(60)]   # every short game won, every long one lost
        self.assertEqual(deepdive.length(rows)["verdict"], "short")
        for r in rows[30:]:
            r["won"] = None   # the long ones could all have been wins
        self.assertIsNone(deepdive.length(rows)["verdict"])

    def test_games_left_early_are_set_apart(self):
        rows = [game(i, True) for i in range(4)]
        rows[0]["left"] = True
        found = deepdive.length(rows)
        self.assertEqual((found["games"], found["left"]), (3, 1))

    def test_nothing_played(self):
        self.assertIsNone(deepdive.length([])["verdict"])


if __name__ == "__main__":
    unittest.main()
