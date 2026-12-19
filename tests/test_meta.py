import json
import os
import tempfile
import time
import unittest
from datetime import datetime, timedelta
from pathlib import Path

from tyr_tracker import analytics, cockpit, server
from tyr_tracker.store import Store
from tests.test_dashboard import game, player


class Meta(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        self.store = Store(self.dir / "t.db")
        self.addCleanup(self.store.close)
        self.store.set_setting("me", "1")

    def save(self, *matches):
        for m in matches:
            self.store.save_match("sha" + m["match_id"], "p", 1, m)

    def versioned(self, number, version, winner=1, status="complete", players=None, day=None):
        g = game(number, winner, players or [player("Me", "1", 1, damage=1200), player("Foe", "3", 0, tank="Ram", damage=600, damage_taken=900)],
                 status=status)
        g["game_version"] = version
        if day:
            g["started_at"] = day
        return g

    def test_updates_are_labelled_by_first_day_and_newest_is_current(self):
        self.save(self.versioned(1, 100, day="2026-11-26T10:00:00"), self.versioned(2, 200, day="2026-12-17T01:00:00"),
                  self.versioned(3, 300, day="2026-12-17T14:00:00"), self.versioned(4, 300, day="2026-12-18T09:00:00"))
        ups = analytics.game_updates(self.store.db)
        self.assertEqual([u["version"] for u in ups], [300, 200, 100])
        # Two updates on one day keep their version numbers apart.
        self.assertEqual(ups[0]["label"], "Update of Dec 17 (300)")
        self.assertEqual(ups[1]["label"], "Update of Dec 17 (200)")
        self.assertEqual(ups[0]["matches"], 2)

    def test_local_meta_defaults_to_current_update_and_can_show_all(self):
        self.save(self.versioned(1, 100, day="2026-11-26T10:00:00"), self.versioned(2, 300, day="2026-12-17T14:00:00"))
        now = analytics.local_meta(self.store.db, "")
        self.assertEqual((now["version"], now["matches"]), (300, 1))
        every = analytics.local_meta(self.store.db, "all")
        self.assertEqual((every["version"], every["label"], every["matches"]), (None, "All updates", 2))
        old = analytics.local_meta(self.store.db, "100")
        self.assertEqual(old["version"], 100)
        self.assertEqual(analytics.local_meta(self.store.db, "999")["version"], 300)  # unknown falls back to current

    def test_damage_per_tank_skips_early_stops_and_keeps_ranges(self):
        self.save(self.versioned(1, 1, winner=1), self.versioned(2, 1, winner=None),
                  self.versioned(3, 1, winner=0, status="no_scoreboard",
                                 players=[player("Me", "1", 1, damage=50), player("Foe", "3", 0, tank="Ram", damage=10)]))
        rows = {r["key"]: r for r in analytics.tank_damage(self.store.db, 1)}
        slow, ram = rows["Slow"], rows["Ram"]
        self.assertEqual((slow["games"], slow["n"]), (3, 2))  # the early stop counts for the win rate only
        self.assertEqual(slow["damage"], 1200)
        self.assertEqual(slow["dpm"], 360)  # 1200 over 200 s
        self.assertTrue(slow["few"])
        self.assertEqual(ram["taken"], 900)
        # One winner unknown: a range, never a single rate from the known results.
        self.assertIsNone(slow["rate"])
        self.assertAlmostEqual(slow["low"], 1 / 3)
        self.assertAlmostEqual(slow["high"], 2 / 3)

    def test_teammate_and_enemy_rates_include_unknown_results(self):
        mates = [player("Me", "1", 1), player("Pal", "2", 1), player("Foe", "3", 0, tank="Ram")]
        self.save(game(1, 1, mates), game(2, None, mates), game(3, 0, mates))
        o = analytics.overview(self.store.db, "1")
        pal = next(r for r in o["teammates"] if r["name"] == "Pal")
        self.assertEqual((pal["games"], pal["wins"], pal["unknown"], pal["rate"]), (3, 1, 1, None))
        self.assertAlmostEqual(pal["high"], 2 / 3)
        ram = next(r for r in o["against"] if r["key"] == "Ram")
        self.assertEqual((ram["games"], ram["unknown"]), (3, 1))
        self.assertIsNone(ram["rate"])
        self.assertAlmostEqual(cockpit.mid(ram), 0.5)


class Status(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        self.store = Store(self.dir / "t.db")
        self.addCleanup(self.store.close)

    def test_waiting_found_and_stale_activity(self):
        (self.dir / "replays").mkdir()
        (self.dir / "replays" / "aaa.replay").write_bytes(b"x")
        (self.dir / "replays" / "bbb.replay").write_bytes(b"x")
        with self.store.db:
            self.store.db.execute("INSERT INTO replays (sha256, archive_path) VALUES ('aaa', 'p')")
        demos = self.dir / "Saved" / "Demos"
        demos.mkdir(parents=True)
        old, new, writing = demos / "a.replay", demos / "b.replay", demos / "c.replay"
        for f in (old, new, writing):
            f.write_bytes(b"x")
        checked = datetime.now() - timedelta(minutes=1)
        os.utime(old, (time.time() - 600, time.time() - 600))  # before the last check: already read
        os.utime(new, (time.time() - 30, time.time() - 30))    # settled since: the next pass reads it
        # `writing` was just written: still settling, so not counted yet.
        self.store.set_setting("last_check", checked.isoformat(timespec="seconds"))
        self.store.set_setting("check_every", "120")
        self.store.set_setting("activity", json.dumps({"text": "Reading new replay x", "number": 1, "total": 2,
                                                         "since": (datetime.now() - timedelta(hours=2)).isoformat(timespec="seconds")}))
        s = server.status(self.store, None, self.dir / "Saved")
        self.assertEqual((s["waiting"], s["found"]), (1, 1))
        self.assertIsNone(s["activity"])  # a watcher that stopped two hours ago isn't reading
        self.assertEqual(s["next_check"], (checked.replace(microsecond=0) + timedelta(seconds=120)).isoformat(timespec="seconds"))
        self.store.set_setting("activity", json.dumps({"text": "Waiting", "paused": True}))
        self.assertTrue(server.status(self.store, None, self.dir / "Saved")["activity"]["paused"])


if __name__ == "__main__":
    unittest.main()
