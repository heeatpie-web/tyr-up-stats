import os
import struct
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

from tyr_tracker import detail, importer, tags, tanks
from tyr_tracker.extract import build_match, map_name
from tyr_tracker.store import Store

TABLE = {1830: "Gameplay.Vehicle.Slow", 1823: "Gameplay.Vehicle.Drone",
         1622: "Gameplay.TalentTree.Slow.Talent026", 5: "Gameplay.Mode.Standard"}


def fake_replay(table=TABLE, scoreboard=True, deaths=1, level="/X/Maps/Map_WindValley"):
    rows = [{"name": "Me", "team": 1, "partyId": None, "kills": 1, "damage": 900, "blocked": 0,
             "assist": 5, "tankIdx": 6},
            {"name": "Foe", "team": 0, "partyId": None, "kills": 0, "damage": 10, "blocked": 20,
             "assist": 0, "tankIdx": 31}]
    state = SimpleNamespace(
        groups_by_path={tags.TAG_TABLE: {"fields": table}}, endgame_stats=rows if scoreboard else [],
        match_meta={"matchDetailsId": "m1"}, death_events=[{}] * deaths)
    roster = [{"name": "Me", "team_id": 1, "steam_id": 7, "vehicle_tag": 14491, "keystone_tag": 12635},
              {"name": "Foe", "team_id": 0, "steam_id": 8, "keystone_tag": tags.NO_TAG}]
    res = {"info": {"timestampIso": "2026-11-26T10:24:07", "lengthInMs": 195103, "changelist": 40016},
           "header": {"guid": "g", "levels": [{"name": level}]}}
    return build_match(res, state, roster, 1)


class Names(unittest.TestCase):
    def test_raw_tags_seen_in_real_replays(self):
        self.assertEqual(tags.tag_index(14491), 1830)
        self.assertEqual(tags.tag_index(12635), 1622)
        self.assertIsNone(tags.tag_index(tags.NO_TAG))
        self.assertIsNone(tags.tag_index(None))

    def test_scoreboard_tank_must_be_unambiguous(self):
        self.assertEqual(tanks.codename_from_scoreboard(TABLE, 31), "Drone")
        self.assertIsNone(tanks.codename_from_scoreboard({**TABLE, 1855: "Gameplay.Vehicle.New"}, 31))

    def test_codename_from_archetype(self):
        self.assertEqual(tanks.codename_from_archetype("Default__BP_Drone_Lowpoly_C"), "Drone")
        self.assertEqual(tanks.codename_from_archetype("Default__BP_Wall_Proxy_C"), "Wall")
        self.assertEqual(tanks.codename_from_archetype("Default__BP_SentinelTank_C"), "Sentinel")
        self.assertEqual(tanks.codename_from_archetype("Default__BP_SlowZone_C"), "Slow")
        self.assertEqual(tanks.codename_from_archetype("Default__BP_Blink_C"), "Blink")
        self.assertIsNone(tanks.codename_from_archetype("Default__BP_MysteryTank_C"))
        self.assertIsNone(tanks.codename_from_archetype("Default__BP_PlayerRecord_C"))
        self.assertIsNone(tanks.codename_from_archetype(None))

    def test_fill_missing_tanks(self):
        state = SimpleNamespace(
            player_identity={
                1: {"class": detail.PLAYER_STATE, "name": "A", "actorGuid": 10},
                2: {"class": detail.PLAYER_STATE, "name": "B", "actorGuid": 20},
                3: {"class": detail.PLAYER_STATE, "name": "C", "actorGuid": 30},
                4: {"class": detail.PLAYER_STATE, "name": "D", "actorGuid": 40},
            },
            avatar_links=[(0.1, 10, 100), (0.2, 10, 101), (0.1, 20, 200), (0.2, 20, 201),
                          (0.1, 30, 300), (0.1, 40, 400)],
            channel_opens=[
                {"actorGuid": 100, "archetypePath": "Default__BP_Drone_Lowpoly_C"},
                {"actorGuid": 101, "archetypePath": "Default__BP_Drone_Lowpoly_C"},
                {"actorGuid": 200, "archetypePath": "Default__BP_Drone_Lowpoly_C"},
                {"actorGuid": 201, "archetypePath": "Default__BP_Blink_C"},
                {"actorGuid": 300, "archetypePath": "Default__BP_Drone_Lowpoly_C"},
                {"actorGuid": 400, "archetypePath": "Default__BP_Blink_C"},
            ],
        )
        players = [{"name": "A", "tank": None}, {"name": "B", "tank": None},
                   {"name": "C", "tank": None}, {"name": "D", "tank": "Wall"}]
        filled = detail.fill_missing_tanks(state, players, skip={"C"})
        self.assertEqual(filled, 1)
        self.assertEqual([p["tank"] for p in players], ["Drone", None, None, "Wall"])

    def test_map_name(self):
        self.assertEqual(map_name("/TyrMapWindValley/Maps/Map_WindValley"), "Wind Valley")


class Extraction(unittest.TestCase):
    def test_complete_match(self):
        match = fake_replay()
        me, foe = match["players"]
        self.assertEqual((match["status"], match["warnings"]), ("complete", []))
        self.assertEqual((me["tank"], me["main_talent"]), ("Slow", "Gameplay.TalentTree.Slow.Talent026"))
        self.assertEqual((foe["tank"], foe["main_talent"]), ("Drone", None))
        self.assertEqual(me["blocked"], 0)

    def test_missing_scoreboard_is_unknown_not_zero(self):
        match = fake_replay(scoreboard=False)
        # The winner is still known, so the result counts; the scoreboard numbers don't.
        self.assertEqual(match["status"], "complete")
        self.assertIsNone(match["players"][0]["blocked"])

    def test_suspicious_data_is_flagged(self):
        self.assertIn("1 kills but 3 deaths", fake_replay(deaths=3)["warnings"][0])

    def test_different_game_version_never_guesses_a_tank(self):
        match = fake_replay(table={})
        self.assertEqual([p["tank"] for p in match["players"]], [None, None])
        self.assertTrue(match["warnings"])


class Detail(unittest.TestCase):
    def test_build_drops_buffs_and_other_tanks(self):
        names = ["Gameplay.TalentTree.Slow.Talent026", "Gameplay.TalentTree.Ram.Talent002",
                 "Gameplay.Components.CoreAmp", "Gameplay.Components.CoreAmp.Buff", "Status.Damaged"]
        self.assertEqual(detail.split_build(names, "Slow"), (["Talent026"], ["CoreAmp"]))
        self.assertEqual(detail.split_build(names, None)[0], [])

    def test_simultaneous_deaths_get_their_own_wreck(self):
        deaths = [{"victim": "A", "killer": "C", "t": 99.6}, {"victim": "B", "killer": None, "t": 99.7}]
        found = [(99.7, "Ranger_Proxy_Destroyed_C", 5, 6), (99.6, "Drone_Destroyed_C", 1, 2)]
        placed = detail.place_deaths(deaths, found, {"A": "Drone", "B": "Ranger"})
        self.assertEqual([(d["x"], d["y"]) for d in placed], [(1, 2), (5, 6)])

    def test_death_without_matching_wreck_has_no_position(self):
        death = [{"victim": "A", "killer": None, "t": 50}]
        for found, tank in (([(50, "Ram_Destroyed_C", 1, 2)], "Drone"), ([(60, "Drone_Destroyed_C", 1, 2)], "Drone"),
                            ([(50, "Ram_Destroyed_C", 1, 2), (50, "Drone_Destroyed_C", 3, 4)], None)):
            self.assertIsNone(detail.place_deaths(death, found, {"A": tank})[0]["x"])

    def test_detail_is_saved_and_replaced(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        store = Store(Path(temp.name) / "t.db")
        self.addCleanup(store.close)
        match = fake_replay()
        match["deaths"] = [{"victim": "Foe", "killer": "Me", "t": 9.5, "x": 1, "y": 2}]
        match["players"][0].update(talents=["Talent026"], components=["CoreAmp"], health=[(0, 100)], track=[])
        for _ in range(2):
            store.save_match("s", "p", 1, match)
        count = lambda table: store.db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
        self.assertEqual([count(t) for t in ("build_parts", "deaths", "timelines")], [2, 1, 1])


class Importing(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.demos = self.root / "Demos"
        self.demos.mkdir()
        self.store = Store(self.root / "data" / "t.db")
        self.addCleanup(self.store.close)

    def write(self, name, body=b"x", age=60, magic=importer.MAGIC):
        path = self.demos / name
        path.write_bytes(struct.pack("<I", magic) + body)
        os.utime(path, (time.time() - age,) * 2)

    def run_import(self, read=lambda p: fake_replay(), **kw):
        return list(importer.import_folder(self.store, self.demos, self.root / "a", read=read, **kw))

    def test_health_counts_copies_reads_and_failures(self):
        from tyr_tracker import server
        self.write("TyrReplay1.replay"); self.write("TyrReplay2.replay", body=b"y")
        reads = iter([fake_replay(), ValueError("bad replay")])
        def read(path):
            found = next(reads)
            if isinstance(found, Exception):
                raise found
            return found
        list(importer.import_folder(self.store, self.demos, self.root / "data" / "replays", read=read))
        h = server.health(self.store, self.root)
        self.assertIsNone(h["latest_has_replay"])   # no match in the log yet: nothing is missing
        self.assertEqual((h["tyr_folder"], h["in_game_folder"], h["copied"], h["read"], h["waiting"], h["missing_copy"]),
                         (True, 2, 2, 1, 0, 0))
        self.assertEqual(len(h["failed"]), 1)
        self.assertTrue(h["failed"][0]["at"].endswith("Z"))

    def test_import_once_even_if_renamed(self):
        self.write("TyrReplay1.replay")
        self.assertEqual(len(self.run_import()), 1)
        (self.demos / "TyrReplay1.replay").rename(self.demos / "TyrReplay2.replay")
        self.assertEqual(self.run_import(), [])

    def test_reused_file_name_is_imported_again(self):
        seen = {}
        self.write("TyrReplay1.replay", b"one")
        self.run_import(seen=seen)
        self.write("TyrReplay1.replay", b"two", age=30)
        self.assertEqual(len(self.run_import(seen=seen)), 1)

    def test_a_stub_written_at_match_start_is_skipped_then_read_when_finished(self):
        seen, stub = {}, lambda p: {**fake_replay(), "duration_s": 0.0, "players": []}
        self.write("TyrReplay1.replay", b"header only", age=60)
        result = self.run_import(read=stub, seen=seen)
        self.assertEqual([r["status"] for _, r in result], ["unfinished"])
        self.assertEqual(self.store.db.execute("SELECT COUNT(*) FROM matches").fetchone()[0], 0)
        self.assertEqual(list((self.root / "a").glob("*.replay")), [])
        self.assertEqual(self.run_import(read=stub, seen=seen), [])  # unchanged, not decoded again
        self.write("TyrReplay1.replay", b"the whole match", age=30)
        self.assertEqual([r["status"] for _, r in self.run_import(seen=seen)], ["complete"])

    def test_while_paused_replays_are_copied_but_read_later(self):
        seen = {}
        self.write("TyrReplay1.replay", b"match")
        self.assertEqual(self.run_import(seen=seen, decode=False), [])
        self.assertEqual(len(list((self.root / "a").glob("*.replay"))), 1)  # safe already
        self.assertEqual([r["status"] for _, r in self.run_import(seen=seen)], ["complete"])

    def test_a_locked_database_is_retried_not_marked_failed(self):
        import sqlite3
        from unittest import mock
        seen = {}
        self.write("TyrReplay1.replay")
        with mock.patch.object(self.store, "save_match", side_effect=sqlite3.OperationalError("database is locked")):
            with self.assertRaises(sqlite3.OperationalError):
                self.run_import(seen=seen)
        self.assertEqual([r["status"] for _, r in self.run_import(seen=seen)], ["complete"])

    def test_a_copy_whose_name_tyr_reused_is_still_read(self):
        seen = {}
        self.write("TyrReplay1.replay", b"match")
        self.assertEqual(self.run_import(seen=seen, decode=False), [])
        self.write("TyrReplay1.replay", b"another match")  # Tyr reuses the name
        self.assertEqual(sorted(r["status"] for _, r in self.run_import(seen=seen)), ["complete", "complete"])

    def test_unfinished_and_foreign_files_are_skipped(self):
        self.write("a.replay", age=0)
        self.write("b.replay", magic=1)
        self.assertEqual(self.run_import(), [])

    def test_failure_keeps_original_and_can_be_retried(self):
        def broken(path):
            raise ValueError("new format")
        self.write("a.replay")
        self.write("b.replay", b"y")
        self.assertEqual([r["status"] for _, r in self.run_import(read=broken)], ["failed"] * 2)
        self.assertEqual(len(list((self.root / "a").glob("*.replay"))), 2)
        fixed = list(importer.reprocess(self.store, self.root / "a", read=lambda p: fake_replay()))
        self.assertEqual({r["status"] for _, r in fixed}, {"complete"})

    def test_worse_replay_does_not_replace_better_one(self):
        self.store.save_match("s1", "p1", 1, fake_replay())
        self.assertFalse(self.store.save_match("s2", "p2", 1, fake_replay(scoreboard=False)))
        self.assertEqual(self.store.my_matches("7")[0]["damage"], 900)

    def test_replay_count_setting(self):
        games = self.root / "SaveGames"
        games.mkdir()
        (games / "SharedGameSettings.sav").write_bytes(
            b"..\x0c\0\0\0ReplayCount\0\x0c\0\0\0IntProperty\0" + bytes(4) + b"\x04\0\0\0\0" + bytes(4) + b"\x11\0\0\0")
        self.assertEqual(importer.replay_count_setting(self.root), 0)
        self.assertIsNone(importer.replay_count_setting(self.root / "nowhere"))

class Winner(unittest.TestCase):
    def test_a_left_match_counts_once_the_log_knows_the_result(self):
        temp = tempfile.mkdtemp()
        store = Store(Path(temp) / "t.db")
        self.addCleanup(store.close)
        store.save_match("s1", "x", 1, {**fake_replay(scoreboard=False), "winning_team": None})
        winner = lambda: store.db.execute("SELECT winner FROM match_winner WHERE match_id='m1'").fetchone()[0]
        self.assertIsNone(winner())
        store.save_log_matches([{"match_id": "m1", "started_at": "2026-11-26T10:24:07", "duration_s": 190, "map": "Wind Valley",
                                 "tank": None, "result": "loss", "steam_id": "7", "player": "Me"}])
        self.assertEqual(winner(), 0)  # "Me" was on team 1 and lost

if __name__ == "__main__":
    unittest.main()
