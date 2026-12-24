import unittest
from datetime import datetime, timedelta
from unittest import mock

from tyr_tracker import highlights
from tyr_tracker.store import Store


def shot(t, damage=200, mine=True, outcome="hit"):
    return {"t": t - 0.5, "end": t, "me_fired": mine, "outcome": outcome, "damage": damage}


def match(deaths=(), duration=300):
    return {"match_id": "a", "map": "Core", "duration_s": duration, "deaths": [{"t": t, "killer": k, "victim": v} for t, k, v in deaths],
            "players": [{"name": "Me", "me": True, "team": 0, "tank": "Helio"}, {"name": "Pal", "team": 0, "tank": "Ark"}, {"name": "Foe", "team": 1, "tank": "Pyre"}]}


class MomentsTest(unittest.TestCase):
    def test_only_your_own_shells_that_did_damage_count(self):
        found = highlights.moments(match(), [shot(50), shot(52), shot(54, mine=False), shot(55, outcome="deflect"), shot(56, damage=0)])
        self.assertEqual([(m["damage"], m["hits"], m["kills"]) for m in found], [(400, 2, 0)])

    def test_a_kill_outweighs_a_little_more_damage(self):
        found = highlights.moments(match([(100, "Me", "Foe")]), [shot(98), shot(100), shot(200), shot(202), shot(204, 210)])
        self.assertEqual((found[0]["kills"], found[0]["damage"]), (1, 400))

    def test_killing_a_teammate_or_yourself_is_no_highlight(self):
        self.assertEqual(highlights.moments(match([(100, "Me", "Pal"), (120, "Me", "Me")]), []), [])

    def test_moments_never_overlap_and_stay_inside_the_match(self):
        found = highlights.moments(match(duration=62), [shot(t) for t in range(1, 62, 4)])
        times = sorted((m["start"], m["end"]) for m in found)
        self.assertGreater(len(times), 1)
        self.assertTrue(all(a[1] <= b[0] for a, b in zip(times, times[1:])))
        self.assertTrue(times[0][0] >= 0 and times[-1][1] <= 62)

    def test_one_scratch_is_not_worth_showing(self):
        self.assertEqual(highlights.moments(match(), [shot(50, 90)]), [])


def game(minute, won=True):
    start = datetime(2026, 5, 4, 12, 0) + timedelta(minutes=minute)
    return {"match_id": f"m{minute}", "started_at": start.isoformat(), "duration_s": 300, "won": won, "detail": True, "left": False, "map": "Core", "tank": "Slow", "tank_name": "Helio"}


class FinishedTest(unittest.TestCase):
    def setUp(self):
        self.store = Store(":memory:")
        self.addCleanup(self.store.close)

    def ask(self, games, minutes, running):
        with mock.patch.object(highlights.analytics, "all_games", return_value=games):
            return highlights.finished(self.store, "me", datetime(2026, 5, 4, 12, 0) + timedelta(minutes=minutes), lambda: running)

    def test_waits_until_you_stop_playing(self):
        games = [game(0), game(10)]
        self.assertIsNone(self.ask(games, 20, True))
        self.assertEqual(self.ask(games, 20, False)["games"], 2)
        self.assertEqual(self.ask(games, 80, True)["games"], 2)   # the game is open, but the sitting is long over

    def test_one_match_old_news_or_seen_is_not_offered(self):
        self.assertIsNone(self.ask([game(0)], 20, False))
        self.assertIsNone(self.ask([game(0), game(10)], 60 * 24 * 4, False))
        found = self.ask([game(0), game(10)], 20, False)
        self.store.set_setting("seen_session", found["key"])
        self.assertIsNone(self.ask([game(0), game(10)], 20, False))


if __name__ == "__main__":
    unittest.main()
