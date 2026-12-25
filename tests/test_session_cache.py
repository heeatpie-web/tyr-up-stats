import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest import mock

from tyr_tracker import briefing, cache
from tyr_tracker.store import Store


def game(minute, won=True, damage=1000, taken=800, mid=None, tank="Slow"):
    start = datetime(2026, 5, 4, 12, 0) + timedelta(minutes=minute)
    return {"match_id": mid or f"m{minute}", "started_at": start.isoformat(), "duration_s": 300, "map": "Core", "tank": tank,
            "tank_name": tank, "won": won, "damage": damage, "damage_taken": taken, "kills": 1, "died_at": None, "detail": True, "left": False}


class SessionSplitTest(unittest.TestCase):
    def test_gap_under_45_minutes_stays_in_one_sitting(self):
        sits = briefing.split_sessions([game(0), game(40), game(100), game(200)])
        self.assertEqual([len(s["games"]) for s in sits], [2, 1, 1])  # 40 -> ends at 45; 100 starts 55 later

    def test_a_sitting_across_midnight_belongs_to_the_day_it_began(self):
        late = game(11 * 60 + 50)
        sits = briefing.split_sessions([late, game(11 * 60 + 58, mid="x")])
        self.assertEqual(len(sits), 1)
        self.assertEqual(sits[0]["start"].date().isoformat(), "2026-05-04")

    def test_usual_prefers_the_tank_when_it_has_enough_games(self):
        others = [game(i * 100, damage=500, tank="A") for i in range(3)] + [game(i * 100 + 5000, damage=2000, tank="B") for i in range(3)]
        self.assertEqual(briefing._usual(others, "damage", "A")[::2], (500, "tank"))
        self.assertEqual(briefing._usual(others, "damage", "C")[::2], (1250, "all"))


class WholeDayTest(unittest.TestCase):
    def test_zero_joins_every_sitting_of_the_day_and_nothing_else(self):
        rows = [{**g, "blocked": 0, "assist": 0} for g in (game(0), game(10, won=False), game(300, damage=2000), game(24 * 60))]   # two sittings, then the next day
        store = Store(":memory:")
        self.addCleanup(store.close)
        pens = {"pens": 0, "bounced": 0, "shells": 0, "by_zone": [], "by_part": [], "by_tank": [], "by_square": []}
        with mock.patch.object(briefing.analytics, "all_games", return_value=rows), mock.patch.object(briefing, "session_pens", return_value=pens):
            ask = lambda number: briefing.day_sessions(store.db, "me", {}, "2026-05-04", number, date(2026, 5, 6))
            whole, last, first = ask(0), ask(None), ask(1)
        self.assertEqual([len(x["session"]["matches"]) for x in (whole, last, first)], [3, 1, 2])
        self.assertEqual((whole["number"], last["number"], len(whole["sessions"])), (0, 2, 2))
        self.assertEqual((whole["session"]["total"]["wins"], whole["session"]["total"]["losses"]), (2, 1))
        self.assertEqual((whole["session"]["start"], whole["session"]["end"]), (first["session"]["start"], last["session"]["end"]))


class TakeawayTest(unittest.TestCase):
    def out(self, zones, shells=None):
        pens = sum(z[1] for z in zones)
        return {"pens": {"pens": pens, "bounced": 0, "shells": shells or pens, "by_zone": [{"name": n, "pens": c, "bounced": 0} for n, c in zones],
                         "by_part": [], "by_tank": [], "by_square": []},
                "deaths": {"list": [], "killers": [], "squares": []}, "damage": {"games": 0, "dealt": None, "taken": None, "usual_dealt": None, "usual_taken": None}}

    def test_names_a_side_with_its_count(self):
        lines = briefing.session_takeaways(self.out([("Left side", 6), ("Front", 2)]))
        self.assertIn("75%", lines[0]["text"])
        self.assertIn("6 of 8", lines[0]["text"])
        self.assertEqual(lines[0]["n"], 8)

    def test_too_few_shells_says_nothing(self):
        self.assertEqual(briefing.session_takeaways(self.out([("Left side", 3)])), [])


class CacheTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.dir.name) / "tyr.db")
        self.db = self.store.db

    def tearDown(self):
        self.store.close()
        self.dir.cleanup()

    def sig(self):
        return cache.signature(self.db, None, 0, date(2026, 5, 4))

    def test_importer_bookkeeping_does_not_change_it_but_real_changes_do(self):
        before = self.sig()
        self.store.set_setting("last_check", "now")
        self.store.set_setting("activity", "busy")
        self.assertEqual(self.sig(), before)
        self.store.set_setting("min_games", "9")
        self.assertNotEqual(self.sig(), before)
        again = self.sig()
        self.db.execute("INSERT INTO log_matches (match_id, started_at, result) VALUES ('a', '2026-05-04T10:00:00', NULL)")
        self.assertNotEqual(self.sig(), again)
        added = self.sig()
        self.db.execute("UPDATE log_matches SET result = 'win'")  # an in-place update, same row count
        self.assertNotEqual(self.sig(), added)

    def test_a_new_day_and_a_new_generation_change_it(self):
        self.assertNotEqual(self.sig(), cache.signature(self.db, None, 0, date(2026, 5, 5)))
        self.assertNotEqual(self.sig(), cache.signature(self.db, None, 1, date(2026, 5, 4)))

    def test_answers_are_worked_out_once_and_dropped_on_a_new_version(self):
        answers, calls = cache.Answers(), []
        make = lambda: calls.append(1) or (200, b"x")
        answers.fetch("v1", "k", make)
        answers.fetch("v1", "k", make)
        self.assertEqual(len(calls), 1)
        answers.fetch("v2", "k", make)
        self.assertEqual(len(calls), 2)

    def test_answers_survive_a_restart_only_for_the_same_data_and_code(self):
        import tempfile
        from pathlib import Path
        from unittest import mock
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder) / "answers.json.gz"
            first = cache.Answers(file=file)
            self.assertFalse(first.load("a"), "nothing kept yet")
            for key in (("/api/cross", (), None), ("/api/overview", (), "now"), ("/api/damage", (("tank", ("Slow",)),), None)):
                first.fetch("a", key, lambda: (200, '{"é":1}'.encode()))
            self.assertFalse(first.save("b", "b"), "the data changed meanwhile")
            self.assertTrue(first.save("a", "a"))
            again = cache.Answers(file=file)
            self.assertFalse(again.load("b"), "other data")
            with mock.patch.object(cache, "code_version", return_value="other"):
                self.assertFalse(again.load("a"), "other code")
            self.assertEqual(len(again.items), 0)
            self.assertTrue(again.load("a"))
            self.assertEqual(list(again.items), [("/api/cross", (), None)])
            self.assertEqual(again.fetch("a", ("/api/cross", (), None), lambda: self.fail("worked out again"))[1].decode(), '{"é":1}')
            again.changed()
            self.assertFalse(file.exists(), "something was changed in the app")
            file.write_bytes(b"damaged")
            self.assertFalse(cache.Answers(file=file).load("a"))

    def test_failures_are_not_kept(self):
        answers, calls = cache.Answers(), []
        make = lambda: calls.append(1) or (500, b"x")
        answers.fetch("v", "k", make)
        answers.fetch("v", "k", make)
        self.assertEqual(len(calls), 2)


if __name__ == "__main__":
    unittest.main()
