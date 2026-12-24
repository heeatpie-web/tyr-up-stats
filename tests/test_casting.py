import json
import unittest
from unittest import mock

from tyr_tracker import briefing, casting
from tyr_tracker.store import Store


def match(points, casts, cost=30, cooldown=10, top=100, health=((0, 1000), (20, 900)), shots=(), deaths=(), duration=100, fights=()):
    return {"match_id": "a", "duration_s": duration, "deaths": [{"t": t, "victim": v, "killer": "Foe"} for t, v in deaths],
            "players": [{"name": "Me", "me": True, "team": 0, "health": [list(h) for h in health]}],
            "telemetry": {"energy": {"Me": {"max": top, "cost": cost, "pts": [list(p) for p in points], "casts": list(casts)}},
                          "build": {"Me": {"AbilityCooldown": [cooldown, 20]}}, "shots": [{"t": t, "by": "Me"} for t in shots]},
            "review": {"fights": [{"start": a, "end": b} for a, b in fights]}}


class OnePlayerTest(unittest.TestCase):
    def test_the_clock_runs_from_your_first_shot_or_hit_until_you_die(self):
        found = casting.of_player(match([(0, 50)], [], shots=[30], health=[(0, 1000), (40, 0)], deaths=[(40, "Me")]), "Me", "Slow")
        self.assertEqual((found["start"], found["end"], found["ready_s"], found["live_s"]), (30, 40, 10, 10))

    def test_it_is_not_ready_while_it_cools_down_or_energy_is_short(self):
        # Cast at 30 leaves 40, enough at once, but the cooldown lasts until 40. Cast at 50 leaves 10: short of energy.
        found = casting.of_player(match([(0, 70), (30, 40), (50, 10)], [30, 50]), "Me", "Slow")
        self.assertEqual(found["ready"], [[20, 30], [40, 50]])
        self.assertEqual(found["ready_s"], 20)

    def test_what_you_could_have_cast_obeys_the_cooldown_and_the_energy_you_earned(self):
        # 95 energy pays for three casts, at 20, 30 and 40; dying at 35 leaves time for only two of them.
        self.assertEqual(casting.of_player(match([(0, 95)], []), "Me", "Slow")["could"], 3)
        self.assertEqual(casting.of_player(match([(0, 95)], [], deaths=[(35, "Me")]), "Me", "Slow")["could"], 2)
        self.assertEqual(casting.of_player(match([(0, 10), (60, 35)], []), "Me", "Slow")["could"], 1)

    def test_energy_earned_across_a_cast_still_counts(self):
        # Thinned points: 40 to 45 across a cast means 35 was earned.
        found = casting.of_player(match([(0, 40), (50, 45)], [50]), "Me", "Slow")
        self.assertEqual((found["casts"], found["could"]), (1, 2))

    def test_it_never_says_you_cast_more_than_you_could(self):
        found = casting.of_player(match([(0, 90), (30, 60), (33, 30), (36, 0)], [30, 33, 36], cooldown=60), "Me", "Slow")
        self.assertEqual((found["casts"], found["could"], found["spare"]), (3, 3, 0))

    def test_casts_before_the_first_shot_are_kept_apart(self):
        found = casting.of_player(match([(0, 60), (5, 30)], [5]), "Me", "Slow")
        self.assertEqual((found["casts"], found["early"], found["could"]), (0, 1, 1))

    def test_a_fight_counts_as_missed_only_when_you_were_in_it_with_the_ability_ready(self):
        hurt = [(0, 1000), (20, 900), (60, 800)]
        fights = [(18, 30), (58, 70), (80, 95)]
        found = casting.of_player(match([(0, 40), (22, 10), (50, 40)], [22], health=hurt, fights=fights), "Me", "Slow")
        self.assertEqual([(f["start"], f["used"], f["missed"]) for f in found["fights"]], [(18, True, False), (58, False, True)])

    def test_a_cast_just_before_a_fight_belongs_to_it(self):
        found = casting.of_player(match([(0, 95), (55, 65)], [55], health=[(0, 1000), (10, 900), (62, 800)], fights=[(60, 75)]), "Me", "Slow")
        self.assertEqual([(f["used"], f["missed"]) for f in found["fights"]], [(True, False)])

    def test_unknown_stays_unknown(self):
        self.assertIsNone(casting.of_player(match([(0, 50)], []), "Me", "Stealth"), "its cooldown starts when the ability ends")
        self.assertIsNone(casting.of_player(match([(0, 50)], [], cost=None), "Me", "Slow"))
        self.assertIsNone(casting.of_player(match([(0, 50)], [], health=[(0, 1000)]), "Me", "Slow"), "no shot and no hit")
        without = match([(0, 50)], [])
        without["telemetry"]["build"] = {}
        self.assertIsNone(casting.of_player(without, "Me", "Slow"))
        self.assertIsNone(casting.of_player({**match([(0, 50)], []), "telemetry": None}, "Me", "Slow"))


class CapstoneTest(unittest.TestCase):
    def test_atlas_counts_unless_its_capstone_halves_the_cost_while_spotted(self):
        one = match([(0, 95)], [])
        self.assertIsNotNone(casting.of_player(one, "Me", "Sonar", "Gameplay.TalentTree.Sonar.Talent027"))
        self.assertIsNone(casting.of_player(one, "Me", "Sonar", "Gameplay.TalentTree.Sonar.Talent026"))
        self.assertIsNone(casting.of_player(one, "Me", "Sonar", None), "not knowing the capstone is not knowing the cost")


class BubbleTest(unittest.TestCase):
    """A Pyre holds one spot 100 m away from 40 to 55 s and does 400 damage to your team."""

    def scene(self, foe=lambda t: (10_000, 0), hurt=400, bubbles=(), casts=()):
        m = match([(0, 95)], casts, health=[(0, 1000), (20, 900)])
        m["players"][0]["track"] = [[t, 0, 0] for t in range(100)]
        m["players"].append({"name": "Foe", "team": 1, "tank": "Pyre", "health": [], "track": [[t, *foe(t)] for t in range(40, 56)]})
        m["review"]["hits"] = [{"t": 45, "source": "Foe", "victim": "Pal", "team": 0, "amount": hurt}]
        m["telemetry"]["abilities"] = [{"kind": "bubble", "player": "Me", "t": t, "end": t + 15, "x": x, "y": 0} for t, x in bubbles]
        return m

    def found(self, m):
        return casting.bubbles(m, "Me", casting.of_player(m, "Me", "Slow"))

    def test_an_enemy_holding_a_spot_and_hurting_your_team_in_reach_is_a_chance(self):
        got = self.found(self.scene())["chances"]
        self.assertEqual([(c["start"], c["end"], c["tank"], c["damage"], c["range_m"]) for c in got], [(40, 55, "Pyre", 400, 100)])

    def test_not_when_it_moved_did_little_or_was_out_of_reach(self):
        self.assertEqual(self.found(self.scene(foe=lambda t: (10_000, t * 500)))["chances"], [])
        self.assertEqual(self.found(self.scene(hurt=60))["chances"], [])
        self.assertEqual(self.found(self.scene(foe=lambda t: (25_000, 0)))["chances"], [])

    def test_not_when_it_was_bubbled_or_nothing_was_ready(self):
        self.assertEqual(self.found(self.scene(bubbles=[(44, 10_500)]))["chances"], [])
        waiting = self.scene()
        waiting["telemetry"]["energy"]["Me"]["pts"] = [[0, 10]]
        self.assertEqual(self.found(waiting)["chances"], [])

    def test_an_enemy_the_bubble_pushed_out_still_counts(self):
        pushed = lambda t: (10_000, 0) if t < 48 else (10_000, 3_000)  # 5 m from the middle, then 30 m
        self.assertEqual(self.found(self.scene(foe=pushed, bubbles=[(44, 10_500)]))["caught"], 1)

    def test_counts_the_bubbles_that_caught_somebody(self):
        got = self.found(self.scene(bubbles=[(44, 10_500), (50, 0)], casts=[]))
        self.assertEqual((got["cast"], got["caught"]), (2, 1))

    def test_a_bubble_touches_a_tank_before_it_reaches_its_middle(self):
        caught = lambda x: self.found(self.scene(bubbles=[(44, x)]))["caught"]
        self.assertEqual((caught(11_500), caught(11_560)), (1, 0))   # 15 m and 15.6 m from the enemy; full size is 13.3 m

    def test_the_bigger_bubble_capstone_reaches_35_percent_farther_out(self):
        m = self.scene(bubbles=[(44, 11_650)])  # 16.5 m from the enemy
        use = casting.of_player(m, "Me", "Slow")
        usual, bigger = (casting.bubbles(m, "Me", use, f"Gameplay.TalentTree.Slow.{t}") for t in ("Talent026", "Talent027"))
        self.assertEqual([b["caught"] for b in (usual, bigger)], [0, 1])


class AcrossTest(unittest.TestCase):
    def setUp(self):
        self.store = Store(":memory:")
        self.addCleanup(self.store.close)
        for i in range(3):
            self.add(f"m{i}", "complete")
        self.add("practice", "sandbox")

    def add(self, match_id, status):
        db = self.store.db
        one = match([(0, 95)], [])["telemetry"]
        used = {"max": 100, "cost": 30, "pts": [[0, 95], [25, 65], [40, 35], [55, 5]], "casts": [25, 40, 55]}
        tel = {"energy": {"Me": one["energy"]["Me"], "Pal": used}, "build": {n: {"AbilityCooldown": [10, 20]} for n in ("Me", "Pal")}, "shots": []}
        with db:
            db.execute("INSERT INTO replays (sha256, archive_path, imported_at) VALUES (?, 'x', '2026-05-04')", (match_id,))
            db.execute("INSERT INTO matches (match_id, replay_sha256, started_at, duration_s, map, status, warnings) VALUES (?, ?, '2026-05-04T12:00:00', 100, 'Core', ?, '[]')", (match_id, match_id, status))
            db.execute("INSERT INTO match_extra VALUES (?, ?)", (match_id, json.dumps({"telemetry": tel})))
            for name, steam in (("Me", "1"), ("Pal", "2")):
                db.execute("INSERT INTO match_players (match_id, name, steam_id, team, tank) VALUES (?, ?, ?, 0, 'Slow')", (match_id, name, steam))
                db.execute("INSERT INTO timelines (match_id, name, health, track) VALUES (?, ?, '[[0, 1000], [20, 900]]', '[]')", (match_id, name))

    def test_you_against_the_others_in_the_same_tank_without_practice(self):
        found = casting.across(self.store.db, "1")
        row = found["tanks"][0]
        self.assertEqual((row["name"], row["you"]["games"], row["you"]["casts"], row["you"]["could"]), ("Helio", 3, 0, 9))
        self.assertEqual((row["others"]["games"], row["others"]["share"], row["you"]["share"]), (3, 1.0, 0.0))

    def test_no_names_leave_the_summary(self):
        self.assertNotIn("Pal", json.dumps(casting.across(self.store.db, "1")))

    def test_a_sitting_adds_up_and_lists_the_fights_it_sat_out(self):
        fight = match([(0, 95)], [], fights=[(18, 40)])
        with mock.patch("tyr_tracker.analytics.match", return_value=fight):
            found = briefing.session_casting(self.store.db, "1", [{"match_id": "m0", "detail": True, "tank": "Slow", "tank_name": "Helio", "map": "Core"},
                                                                  {"match_id": "log", "detail": False, "tank": "Slow", "tank_name": "Helio", "map": "Core"}])
        self.assertEqual((found["games"], found["casts"], found["could"], found["fights"]), (1, 0, 3, 1))
        self.assertEqual((found["missed"][0]["start"], found["missed"][0]["map"]), (18, "Core"))
        self.assertIsNone(briefing.session_casting(self.store.db, "1", []))

    def test_only_tanks_you_drive_are_listed(self):
        self.assertEqual(casting.across(self.store.db, "9")["tanks"], [])


if __name__ == "__main__":
    unittest.main()
