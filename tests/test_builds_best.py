import json
import tempfile
import unittest
from pathlib import Path

from tyr_tracker import analytics, builds, gamedata, server
from tyr_tracker.store import Store

KIT = ["VulnBreaker", "ShellCharger"]


@unittest.skipUnless(gamedata.catalog()["tanks"], "game data submodule is missing")
class BestBuilds(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Store(Path(temp.name) / "t.db")
        self.addCleanup(self.store.close)
        nodes = gamedata.catalog()["trees"]["Slow"]["nodes"]
        self.mains = [n["talent"] for n in nodes if n["main"]]
        builds.add(self.store, builds.make_code("Slow", "Fake Build", KIT, ["Standard", "HighExplosive"], {self.mains[0]: 1}))
        self.build_id = self.store.db.execute("SELECT id FROM builds").fetchone()[0]
        builds.use(self.store, "9", self.build_id)

    def game(self, n, damage, kills=1, died_at=None, main=0, loadout=None, tank="Slow"):
        match_id = f"m{n}"
        db = self.store.db
        with db:
            db.execute("INSERT INTO replays (sha256, archive_path, match_id, extractor_version) VALUES (?,?,?,1)", (match_id, match_id, match_id))
            db.execute("INSERT INTO matches (match_id, replay_sha256, warnings, map, status, mode) VALUES (?,?,'[]','Core','complete','Standard')", (match_id, match_id))
            if loadout:
                db.execute("INSERT INTO match_extra VALUES (?,?)", (match_id, json.dumps({"loadout": loadout})))
        return {"match_id": match_id, "started_at": f"2099-01-01T10:{n:02d}:00", "duration_s": 600, "map": "Core", "tank": tank, "tank_name": "Helio",
                "name": "Fake Pilot", "damage": damage, "blocked": 100 * n, "assist": 5, "kills": kills, "died_at": died_at, "detail": True, "won": n % 2 == 0,
                "main_talent": f"Gameplay.TalentTree.{self.mains[main]}" if main is not None else None}

    def test_top_matches_name_their_build_and_few_games_are_faded(self):
        other = {"player": "Fake Pilot", "tank": "Slow", "keystone": self.mains[1].rsplit(".", 1)[-1], "shells": ["Standard", "HighExplosive"],
                 "talents": [], "components": ["VulnBreaker"], "event_components": []}
        games = [self.game(1, 1000, died_at=300), self.game(2, 3000), self.game(3, 2000, died_at=500),  # the saved build in use
                 self.game(4, 9000, kills=5, main=1, loadout=other),                                      # a loadout no saved build has
                 self.game(5, 700, main=None, tank="Ram")]                                             # no build known at all
        found = builds.bests(self.store, "9", games, len)
        self.assertEqual((found["attributed"], found["unattributed"]), (4, 1))
        top = found["top"]["damage"]
        self.assertEqual([r["match_id"] for r in top], ["m4", "m2", "m3", "m1"])
        by_key = {b["key"]: b for b in found["builds"]}
        self.assertEqual(by_key[top[1]["build"]]["label"], "Fake Build")
        self.assertEqual(by_key[top[0]["build"]]["source"], "replay")
        # The 9000-damage game is one game on its own build: it tops the list but is marked few.
        saved = by_key[f"saved:{self.build_id}"]
        self.assertEqual((saved["games"], saved["few"], saved["avg"]["damage"]), (3, False, 2000))
        self.assertTrue(by_key[top[0]["build"]]["few"])
        # Per tank, the build with at least 3 games wins over a hotter one-game build.
        best, = found["best"]["damage"]
        self.assertEqual((best["build"], best["n"], best["few"], best["builds"]), (f"saved:{self.build_id}", 3, False, 2))

    def test_survival_ranks_time_alive_and_rate_counts_survivors(self):
        games = [self.game(1, 100, died_at=120), self.game(2, 100), self.game(3, 100, died_at=590)]
        found = builds.bests(self.store, "9", games, len)
        self.assertEqual([(r["match_id"], r["value"], r["survived"]) for r in found["top"]["survival"]], [("m2", 600, True), ("m3", 590, False), ("m1", 120, False)])
        self.assertAlmostEqual(found["builds"][0]["avg"]["survival"], 1 / 3)

    def test_routes_answer_even_with_no_player(self):
        found = server.answer(self.store, "/api/build-bests", {"days": ["7"]})
        self.assertEqual((found["attributed"], found["top"]["damage"]), (0, []))
        self.assertEqual(server.answer(self.store, "/api/heat-results", {"map": ["Core"]}), {"all": 0, "win": 0, "loss": 0, "none": 0})

    def test_nothing_is_guessed_without_replays(self):
        log_only = {"match_id": "x", "started_at": "2099-01-01T00:00:00", "tank": "Slow", "tank_name": "Helio", "detail": False, "main_talent": None, "damage": 5}
        found = builds.bests(self.store, "9", [log_only], len)
        self.assertEqual((found["attributed"], found["builds"], found["top"]["damage"], found["best"]["damage"]), (0, [], [], []))


if __name__ == "__main__":
    unittest.main()
