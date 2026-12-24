import unittest
from datetime import datetime
from unittest import mock

from tyr_tracker import nextmatch, server


def found(**me):
    s = {"died": False, "alive": 300, "ally_gap_at_death_m": None, "lasted_after_first_hit": None, **me}
    return {"match_id": "a", "duration_s": 300, "deaths": [], "players": [{"name": "Me", "me": True, "team": 0, "tank": "Helio"}], "telemetry": {}, "review": {"me": s, "hits": [], "fights": []}}


def shell(outcome, mine=True, zone=None):
    return {"me_fired": mine, "me_target": not mine, "outcome": outcome, "zone": zone, "end": 50, "damage": 100}


class RulesTest(unittest.TestCase):
    def keys(self, *args, **kw):
        return [r["key"] for r in nextmatch.rules(*args, **kw)]

    def test_a_clean_match_has_nothing_to_fix(self):
        self.assertEqual(self.keys(found(), [], None), [])

    def test_dying_alone_and_dying_fast(self):
        self.assertEqual(self.keys(found(died=True, ally_gap_at_death_m=214, lasted_after_first_hit=12), [], None), ["alone", "cover"])

    def test_missing_needs_enough_shells(self):
        self.assertEqual(self.keys(found(), [shell("miss")] * 3 + [shell("hit")], None), [])
        self.assertEqual(self.keys(found(), [shell("miss")] * 4 + [shell("hit")] * 2, None), ["miss"])
        self.assertEqual(self.keys(found(), [shell("deflect")] * 4 + [shell("hit")] * 4, None), ["bounce"])

    def test_showing_your_side_uses_the_zone_names_shots_gives(self):
        side = [shell("hit", mine=False, zone=z) for z in ("Left side", "Right side", "Rear", "Front")]
        self.assertEqual(self.keys(found(), side, None), ["side"])
        self.assertEqual(self.keys(found(), [shell("hit", mine=False, zone="Front")] * 4, None), [])

    def test_the_ability_and_the_bubble(self):
        cast = {"fights": [{"start": 100, "ready_s": 24, "missed": True}], "bubbles": {"chances": [{"start": 139, "end": 152, "tank": "Pyre", "damage": 664, "range_m": 161}]}}
        got = nextmatch.rules(found(), [], cast)
        self.assertEqual([r["key"] for r in got], ["bubble"], "the bubble says more than the ability line, so only it shows")
        self.assertIn("664", got[0]["why"])
        self.assertEqual(self.keys(found(), [], {**cast, "bubbles": None}), ["ability"])


class TipTest(unittest.TestCase):
    def tip(self, *per_match, now=datetime(2026, 5, 4, 12, 10)):
        games = [{"match_id": f"m{i}", "detail": True, "left": False, "started_at": "2026-05-04T12:00:00.898000", "duration_s": 300.4, "tank": "Slow"} for i in range(len(per_match))]
        with mock.patch.object(nextmatch.analytics, "all_games", return_value=games), \
                mock.patch.object(nextmatch, "_of", side_effect=lambda db, me, game: per_match[int(game["match_id"][1:])]):
            return nextmatch.tip(None, "1", now=now)

    def rule(self, key, weight):
        return {"key": key, "do": key.title(), "why": f"Because {key}.", "weight": weight, "at": None}

    def test_the_heaviest_wins_but_a_habit_beats_a_one_off(self):
        self.assertEqual(self.tip([self.rule("a", 3), self.rule("b", 2)])["key"], "a")
        found = self.tip([self.rule("a", 3), self.rule("b", 2)], [self.rule("b", 2)], [self.rule("b", 2)])
        self.assertEqual((found["key"], found["times"], found["of"]), ("b", 3, 3))

    def test_a_clean_match_says_so(self):
        self.assertEqual(self.tip([])["key"], None)

    def test_old_news_is_no_news(self):
        self.assertIsNone(self.tip([self.rule("a", 3)], now=datetime(2026, 5, 4, 15, 0)))
        self.assertIsNone(self.tip())

    def test_a_dismissed_tip_stays_away_until_the_next_match(self):
        class FakeStore:
            db, seen = None, None
            def me(self): return "1"
            def setting(self, key): return self.seen
        store = FakeStore()
        with mock.patch.object(server.nextmatch, "tip", return_value={"match_id": "m1"}):
            self.assertEqual(server.answer(store, "/api/next-tip", {}), {"tip": {"match_id": "m1"}})
            store.seen = "m1"
            self.assertEqual(server.answer(store, "/api/next-tip", {}), {"tip": None})
            store.seen = "m0"
            self.assertIsNotNone(server.answer(store, "/api/next-tip", {})["tip"])


if __name__ == "__main__":
    unittest.main()
