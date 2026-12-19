import json
import tempfile
import unittest
from pathlib import Path

from tyr_tracker import analytics, coaching
from tyr_tracker.server import MAP_FIT
from tyr_tracker.store import Store


class HeatmapResultFilter(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Store(Path(temp.name) / "t.db")
        self.addCleanup(self.store.close)
        db = self.store.db
        # w: your team (0) wins; l: the other team wins; n: the replay stops before a scoreboard, so no winner.
        with db:
            for match_id, winner, tank in (("w", 0, "Slow"), ("l", 1, "Slow"), ("l2", 1, "Ram"), ("n", None, "Slow")):
                db.execute("INSERT INTO replays (sha256, archive_path, match_id, extractor_version) VALUES (?,?,?,1)", (match_id, match_id, match_id))
                db.execute("INSERT INTO matches (match_id, replay_sha256, warnings, map, status, mode, winning_team, duration_s) VALUES (?,?,'[]','Divide','complete','Standard',?,60)", (match_id, match_id, winner))
                db.execute("INSERT INTO match_players (match_id, name, steam_id, team, tank) VALUES (?,'Fake Me','1',0,?)", (match_id, tank))
                db.execute("INSERT INTO match_players (match_id, name, steam_id, team, tank) VALUES (?,'Fake Foe','2',1,'Ram')", (match_id,))
                db.execute("INSERT INTO deaths VALUES (?,'Fake Me',NULL,5,62476,-123378)", (match_id,))
                db.execute("INSERT INTO timelines VALUES (?,'Fake Me','[]',?)", (match_id, json.dumps([[0, 62476, -123378], [3, 62476, -123378]])))

    def test_each_choice_keeps_only_its_matches(self):
        db = self.store.db
        self.assertEqual(analytics.result_ids(db, "1", "win"), {"w"})
        self.assertEqual(analytics.result_ids(db, "1", "loss"), {"l", "l2"})
        self.assertEqual(analytics.result_ids(db, "1", "none"), {"n"})
        self.assertIsNone(analytics.result_ids(db, "1", ""))
        fit = MAP_FIT["Divide"]
        shown = lambda result, tank=None: sorted({d["match_id"] for d in analytics.death_map(db, "1", "Divide", fit, tank=tank, result=result)["deaths"]})
        self.assertEqual([shown(None), shown("win"), shown("loss"), shown("none")], [["l", "l2", "n", "w"], ["w"], ["l", "l2"], ["n"]])
        self.assertEqual(shown("loss", "Slow"), ["l"])
        self.assertEqual({r["map"]: r["games"] for r in coaching.heat_maps(db, "1", None, "none")}, {"Divide": 1})

    def test_counts_per_result_for_the_map_and_tank(self):
        db = self.store.db
        self.assertEqual(analytics.heat_result_counts(db, "1", "Divide"), {"all": 4, "win": 1, "loss": 2, "none": 1})
        self.assertEqual(analytics.heat_result_counts(db, "1", "Divide", "Slow"), {"all": 3, "win": 1, "loss": 1, "none": 1})
        self.assertEqual(analytics.heat_result_counts(db, "1", "Core"), {"all": 0, "win": 0, "loss": 0, "none": 0})


if __name__ == "__main__":
    unittest.main()
