import json
import struct
import tempfile
import types
import unittest
from pathlib import Path

from tyr_tracker import analytics, detail
from tyr_tracker.extract import map_name
from tyr_tracker.server import MAP_FIT
from tyr_tracker.store import Store


class MapTests(unittest.TestCase):
    def test_squares_match_the_ingame_minimap(self):
        # Measured in game on Divide: the spawn marker sits in square B2.
        self.assertEqual(analytics.square(62476, -123378, MAP_FIT["Divide"]), "B2")
        self.assertIsNone(analytics.square(0, 0, MAP_FIT["Divide"]))

    def test_a_reworked_map_keeps_its_name(self):
        self.assertEqual(map_name("/TyrMapCore/Maps/Map_Core_V2"), "Core")
        self.assertEqual(map_name("/TyrMapWindValley/Maps/Map_WindValley"), "Wind Valley")

    def test_time_is_capped_when_a_tank_goes_unseen(self):
        self.assertEqual(analytics.time_spent([[0, 1, 2], [1, 3, 4], [61, 5, 6]]), [(1, 2, 1), (3, 4, 5)])


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.folder.name) / "t.db")

    def tearDown(self):
        self.store.close()
        self.folder.cleanup()

    def log(self, match_id, start, result=None, tank="Slow"):
        self.store.save_log_matches([{"match_id": match_id, "started_at": start, "duration_s": 60, "map": "Core",
                                      "tank": tank, "result": result, "steam_id": "1", "player": "Me"}])

    def battle(self, ended, result="loss"):
        return {"ended_at": ended, "map": "Core", "tank": "Slow", "result": result, "damage": 500, "assist": 1,
                "blocked": 2, "kills": 3, "xp": 4}

    def test_battle_fills_in_an_unknown_result(self):
        self.log("a", "2026-01-01T10:00:00")
        self.assertEqual(self.store.save_battles("1", [self.battle("2026-01-01T10:01:00")]), (1, []))
        self.log("a", "2026-01-01T10:00:00")  # reading the log again must not undo it
        game, = analytics.all_games(self.store.db, "1")
        self.assertEqual((game["won"], game["damage"]), (False, 500))

    def test_battle_that_could_be_two_matches_is_refused(self):
        self.log("a", "2026-01-01T10:00:00")
        self.log("b", "2026-01-01T10:01:00")
        saved, lost = self.store.save_battles("1", [self.battle("2026-01-01T10:01:30"), self.battle("2026-01-05T10:00:00")])
        self.assertEqual((saved, len(lost)), (0, 2))

    def test_death_map_splits_sides_and_filters_by_my_tank(self):
        db = self.store.db
        with db:
            db.execute("INSERT INTO replays (sha256, archive_path, match_id, extractor_version) VALUES ('s','s','m',1)")
            db.execute("INSERT INTO matches (match_id, replay_sha256, warnings, map, status, mode) VALUES ('m','s','[]','Divide','complete','Standard')")
            for name, steam, team, tank in (("Me", "1", 0, "Slow"), ("Pal", "2", 0, "Ram"), ("Foe", "3", 1, "Ram")):
                db.execute("INSERT INTO match_players (match_id, name, steam_id, team, tank) VALUES ('m',?,?,?,?)", (name, steam, team, tank))
                db.execute("INSERT INTO deaths VALUES ('m',?,NULL,5,62476,-123378)", (name,))
                db.execute("INSERT INTO timelines VALUES ('m',?,'[]',?)", (name, json.dumps([[0, 62476, -123378], [3, 62476, -123378]])))
        found = analytics.death_map(db, "1", "Divide", MAP_FIT["Divide"])
        self.assertEqual(sorted(d["side"] for d in found["deaths"]), ["ally", "enemy", "me"])
        self.assertEqual(found["squares"], [{"square": "B2", "seconds": 3, "me": 1, "ally": 1, "enemy": 1, "other": 0}])
        self.assertEqual(found["matches"], 1)
        self.assertEqual(analytics.death_map(db, "1", "Divide", tank="Ram")["deaths"], [])


class LinkTests(unittest.TestCase):
    def state(self, links, cls):
        return types.SimpleNamespace(avatar_links=links, death_events=["old"], raw_prop_samples={(cls, "AvatarActor"): [(1.0, 0, 32, 8, b"\x8c")]})

    def test_links_are_read_under_the_new_name(self):
        reader = lambda payload, bits: types.SimpleNamespace(int_packed=lambda: struct.unpack("B", payload)[0] >> 1)
        decoder = types.SimpleNamespace(BitReader=reader, derive_death_events=lambda state: ["new"])
        new = self.state([], "TyrAbilitySystemComponent")
        detail.repair_links(decoder, new)
        self.assertEqual((new.avatar_links, new.death_events), ([(1.0, 32, 70)], ["new"]))
        old = self.state([(0, 1, 2)], "TyrAbilitySystemComponent")
        detail.repair_links(decoder, old)
        self.assertEqual((old.avatar_links, old.death_events), ([(0, 1, 2)], ["old"]))


if __name__ == "__main__":
    unittest.main()
