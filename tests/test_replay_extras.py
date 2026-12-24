"""Shells, running stats, team counts, the match phase and your own build from a replay.
Every payload here is built bit by bit in the shapes measured in real replays."""
import json
import os
import struct
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

from tyr_tracker import analytics, builds, detail, extract, gamedata, importer, loadout, server
from tyr_tracker.store import Store

DECODER = extract._decoder()


class Bits:
    """Writes bits the way the decoder's BitReader reads them: lowest bit first."""

    def __init__(self):
        self.bits = []

    def int(self, value, n):
        self.bits += [(value >> i) & 1 for i in range(n)]
        return self

    def bit(self, value):
        return self.int(int(value), 1)

    def packed(self, value):
        while True:
            more = value >= 128
            self.int((value & 127) << 1 | more, 8)
            value >>= 7
            if not more:
                return self

    def reader(self):
        return DECODER.BitReader(*self.done())

    def done(self):
        data = bytearray((len(self.bits) + 7) // 8)
        for i, b in enumerate(self.bits):
            data[i >> 3] |= b << (i & 7)
        return bytes(data), len(self.bits)


TABLE = {200: "Gameplay.Ammunition.Type.HighExplosive", 201: "Gameplay.Ammunition.Type.Mobility",
         202: "Gameplay.Ammunition.Type.Impact", 300: "Gameplay.Stats.Damage", 301: "Gameplay.Stats.DamageTaken",
         302: "Gameplay.Stats.Blocked", 303: "Gameplay.Stats.Destroyed", 310: "Gameplay.Score.PlayerCount",
         400: "Gameplay.Vehicle.Slow"}


def ammo(count, slots):
    """Shell array: count, then per slot its handle, one inner property and a 0, then a 0."""
    out = Bits().packed(count)
    for slot, tag in slots:
        out.packed(slot + 1).packed(30).packed(17).bit(1).packed(tag).packed(0)
    return out.packed(0)


def stacks(changed, removed=(), lead=18):
    """A tag-stack change; `lead` is 18 bits before the tag in StatTags, 17 in TeamTags."""
    out = Bits().bit(1).int(7, 32).int(6, 32).int(len(removed), 32).int(len(changed), 32)
    for entry in removed:
        out.int(entry, 32)
    for entry, tag, value in changed:
        out.int(entry, 32).int(0, lead).packed(tag).int(0, 16).int(value, 32).int(0, 8)
    return out.done()


class Readers(unittest.TestCase):
    def test_bit_writer_matches_the_decoder(self):
        reader = Bits().bit(1).packed(5).packed(1622).int(123456, 32).reader()
        self.assertEqual((reader.read_bit(), reader.int_packed(), reader.int_packed(), reader.read_bits_int(32)),
                         (True, 5, 1622, 123456))
        self.assertTrue(reader.at_end())

    def test_shell_slots(self):
        read = lambda bits: detail.read_ammo_slots(bits.reader(), TABLE)
        self.assertEqual(read(ammo(3, [(1, 200), (2, 201)])), (3, {1: "HighExplosive", 2: "Mobility"}))
        self.assertEqual(read(ammo(3, [(2, 202)])), (3, {2: "Impact"}))
        self.assertIsNone(read(ammo(3, [(1, 300)])))            # not a shell
        self.assertIsNone(read(ammo(3, [(1, 200)]).int(0, 3)))  # left-over bits

    def test_shells_per_player_keep_later_changes(self):
        rows = [(0.4, 1, 52, *ammo(3, [(1, 200), (2, 201)]).done()[::-1]), (90.0, 1, 52, *ammo(3, [(2, 202)]).done()[::-1])]
        state = SimpleNamespace(raw_prop_samples={("BP_TyrPlayerState_C", "AmmunitionTagContainer"): rows})
        self.assertEqual(detail.collect_shells(DECODER, state, TABLE), {52: ["HighExplosive", "Impact"]})

    def test_tag_stacks(self):
        data, bits = stacks([(1, 300, 150), (2, 301, 40)])
        self.assertEqual(detail.read_tag_stacks(DECODER, data, bits, TABLE, "Gameplay.Stats."),
                         ([], [(1, "Damage", 150), (2, "DamageTaken", 40)]))
        data, bits = stacks([(1, 310, 7)], lead=17)
        self.assertEqual(detail.read_tag_stacks(DECODER, data, bits, TABLE, "Gameplay.Score."), ([], [(1, "PlayerCount", 7)]))
        data, bits = stacks([], removed=[1])
        self.assertEqual(detail.read_tag_stacks(DECODER, data, bits, TABLE, "Gameplay.Score."), ([1], []))
        data, bits = stacks([(1, 200, 3)])
        self.assertIsNone(detail.read_tag_stacks(DECODER, data, bits, TABLE, "Gameplay.Stats."))

    def test_running_totals_team_counts_and_phase(self):
        rpc = lambda t, actor, payload: (t, 1, actor, "x", payload[1], payload[0])
        state = SimpleNamespace(
            player_identity={1: {"class": "BP_PlayerRecord_C", "actorGuid": 48, "name": "Me"}},
            team_info={24: {"teamId": 1}},
            event_rpcs={"StatTags": [rpc(50.0, 48, stacks([(1, 300, 150)])), rpc(60.0, 48, stacks([(2, 301, 90), (1, 300, 400)])),
                                     rpc(61.0, 99, stacks([(1, 300, 5)]))],
                        "TeamTags": [rpc(0.0, 24, stacks([(1, 310, 8)], lead=17)), rpc(70.0, 24, stacks([(1, 310, 7)], lead=17)),
                                     rpc(80.0, 24, stacks([], removed=[1]))]},
            raw_prop_samples={detail.MATCH_PHASE: [(6.9, 1, 3, 3, b"\x02"), (0.4, 1, 3, 3, b"\x01"), (16.0, 1, 3, 3, b"\x03")]})
        series = detail.collect_stats(DECODER, state, TABLE)
        self.assertEqual(list(series), ["Me"])  # actor 99 isn't a known player
        self.assertEqual(series["Me"][-1], (60.0, {"damage": 400, "damage_taken": 90, "blocked": 0, "assist": 0, "kills": 0}))
        self.assertEqual(detail.collect_team_counts(DECODER, state, TABLE), {1: [(0.0, 8), (70.0, 7), (80.0, 0)]})
        self.assertEqual(detail.phase_start(state), 16.0)

    def test_downsample(self):
        points = list(range(1000))
        small = detail.downsample(points)
        self.assertEqual((len(small), small[0], small[-1]), (120, 0, 999))
        self.assertEqual(detail.downsample([1, 2]), [1, 2])


class Decoding(unittest.TestCase):
    def test_fast_decode_puts_everything_back(self):
        movement, init, names = DECODER.try_decode_rep_movement, DECODER.State.__init__, DECODER.EVENT_RPC_NAMES
        with extract._fast(DECODER):
            self.assertIn("StatTags", DECODER.EVENT_RPC_NAMES)
            state = DECODER.State()
            state.time = 1.5
            state.guid_paths[7] = "/Game/X/GE_A"
            state.time = 9.0
            state.guid_paths[7] = "/Game/X/GE_A"
            self.assertEqual(state.guid_paths.first, {7: 1.5})
        self.assertEqual((DECODER.try_decode_rep_movement, DECODER.State.__init__, DECODER.EVENT_RPC_NAMES), (movement, init, names))
        self.assertEqual(DECODER.class_key("/Game/BP_Ram.BP_Ram_C"), "BP_Ram_C")

    def test_unreadable_file_has_no_match_id(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "x.replay"
            path.write_bytes(b"nope")
            self.assertIsNone(extract.peek_match_id(path))


INDEX = {"loadout": {"/G/GE_Health": {"Slow.Talent003"}, "/G/GE_Ammo": {"Slow.Talent005", "Ram.Talent001"},
                     "/G/GE_Shared": {"Slow.Talent003", "Slow.Talent009"}, "/G/GE_Key": {"Slow.Talent027"},
                     "/G/GE_Gear": {"RedirectorGear"}},
         "any": {"/G/GE_Gear": {"RedirectorGear", "SidescrapeGear"}, "/G/GE_Hard": {"AdaptiveHardening"}},
         "keystones": {"Slow.Talent027"}, "detectable": set()}


class OwnBuild(unittest.TestCase):
    def test_effects_at_spawn_give_talents_and_components(self):
        seen = [(1.0, "/G/GE_Health"), (1.0, "/G/GE_Ammo"), (1.5, "/G/GE_Key"), (1.0, "/G/GE_Gear"),
                (1.0, "/G/GE_Shared"), (3.0, "/G/GE_Unknown"), (55.0, "/G/GE_Hard")]
        found = loadout.from_effects(seen, "Slow", 0.9, INDEX)
        # The keystone is left out; the shared effect is explained by Talent003.
        self.assertEqual(found, {"talents": ["Talent003", "Talent005"], "components": ["RedirectorGear"],
                                 "event_components": ["AdaptiveHardening", "SidescrapeGear"]})

    def test_an_unexplained_shared_effect_leaves_talents_unknown(self):
        found = loadout.from_effects([(1.0, "/G/GE_Shared")], "Slow", 1.0, INDEX)
        self.assertIsNone(found["talents"])

    def test_effects_after_the_spawn_window_dont_count(self):
        found = loadout.from_effects([(5.0, "/G/GE_Health")], "Slow", 1.0, INDEX)
        self.assertEqual(found["talents"], [])
        self.assertIsNone(loadout.from_effects([], None, 1.0, INDEX))


def detectable_talents():
    effects = gamedata.effects()
    return sorted(k for k in effects["detectable"] if k.startswith("Slow.") and k not in effects["keystones"])


@unittest.skipUnless(gamedata.catalog()["tanks"], "game data submodule is missing")
class ReplayBuilds(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.store = Store(self.root / "t.db")
        self.addCleanup(self.store.close)
        self.store.set_setting("me", "9")
        self.talents = detectable_talents()[:3]
        self.keystone = next(n["talent"] for n in gamedata.catalog()["trees"]["Slow"]["nodes"] if n["main"])

    def code(self, name, talents, ammo=("HighExplosive", "Mobility"), parts=("RedirectorGear",)):
        return builds.make_code("Slow", name, list(parts), list(ammo), {t: 1 for t in [*talents, self.keystone]})

    def match(self, match_id, talents, shells=("HighExplosive", "Mobility"), events=(), started="2099-01-01T12:00:00"):
        short = lambda key: key.split(".")[-1]
        players = [{"name": "Me", "steam_id": "9", "clan": None, "team": 0, "party_id": None, "tank": "Slow",
                    "main_talent": "Gameplay.TalentTree." + self.keystone, "kills": 1, "damage": 900, "blocked": 0,
                    "assist": 0, "damage_taken": 1200, "shells": list(shells), "talents": [], "components": [],
                    "health": [], "track": []},
                   {"name": "Foe", "steam_id": "8", "clan": None, "team": 1, "party_id": None, "tank": "Ram",
                    "main_talent": None, "kills": 0, "damage": 10, "blocked": 0, "assist": 0, "damage_taken": 900,
                    "shells": ["Impact"], "talents": ["Talent001"], "components": [], "health": [], "track": []}]
        own = {"player": "Me", "tank": "Slow", "keystone": short(self.keystone), "shells": list(shells),
               "talents": None if talents is None else sorted(short(t) for t in talents),
               "components": ["RedirectorGear"], "event_components": list(events)}
        match = {"match_id": match_id, "started_at": started, "duration_s": 300, "game_version": 1, "map": "Core",
                 "mode": "Standard", "winning_team": 0, "status": "complete", "warnings": [], "players": players,
                 "deaths": [], "loadout": own, "phase_start": 16.0, "team_alive": {0: [[0.0, 8]], 1: [[0.0, 8], [100.0, 7]]},
                 "my_stats": [{"t": 50.0, "damage": 150, "damage_taken": 0, "blocked": 0, "assist": 0, "kills": 0}]}
        self.store.save_match(match_id, Path(f"{match_id}.replay"), extract.EXTRACTOR_VERSION, match)

    def ids(self):
        return {r["name"]: r["id"] for r in self.store.db.execute("SELECT id, name FROM builds")}

    def test_a_match_goes_on_the_saved_build_with_exactly_its_talents(self):
        builds.add(self.store, self.code("Exact", self.talents) + " " + self.code("Fewer", self.talents[:2]))
        self.match("m1", self.talents)
        self.match("m2", self.talents[:1])  # no saved build has only this talent
        found = {b["name"]: b for b in analytics.my_builds(self.store, "9")}
        self.assertEqual((found["Exact"]["from_replay"], found["Exact"]["record"]["games"], found["Fewer"]["record"]), (1, 1, None))
        unsaved = server.answer(self.store, "/api/replay-builds", {})
        self.assertEqual([(u["games"], [t["key"] for t in u["talents"]], [s["key"] for s in u["shells"]]) for u in unsaved],
                         [(1, [self.talents[0].split(".")[-1]], ["HighExplosive", "Mobility"])])
        self.assertEqual((unsaved[0]["keystone"]["key"], unsaved[0]["could_be"]), (self.keystone.split(".")[-1], []))

    def test_builds_with_the_same_talents_need_the_shells_to_tell_them_apart(self):
        builds.add(self.store, self.code("A", self.talents) + " " + self.code("B", self.talents, ammo=("Impact", "Mobility")))
        self.match("m1", self.talents)
        self.assertEqual({b["name"]: b["from_replay"] for b in analytics.my_builds(self.store, "9")}, {"A": 1, "B": 0})
        builds.add(self.store, self.code("C", self.talents, parts=("RedirectorGear", "MicroPlating")))
        self.assertEqual({b["name"]: b["from_replay"] for b in analytics.my_builds(self.store, "9")}, {"A": 0, "B": 0, "C": 0})

    def test_unknown_talents_assign_nothing_and_a_contradicted_build_in_use_is_skipped(self):
        builds.add(self.store, self.code("Used", self.talents))
        builds.use(self.store, "9", self.ids()["Used"])
        self.store.db.execute("UPDATE build_use SET since = '2000-01-01T00:00:00'")
        self.store.db.commit()
        self.match("m1", None)                     # the replay couldn't tell: the build in use counts
        self.match("m2", self.talents[:1], started="2099-01-02T12:00:00")  # the replay shows something else
        used, = analytics.my_builds(self.store, "9")
        self.assertEqual((used["from_replay"], used["record"]["games"], used["skipped"]), (0, 1, 1))

    def test_match_page_shows_your_loadout_and_timelines(self):
        builds.add(self.store, self.code("Exact", self.talents, parts=("RedirectorGear", "AdaptiveHardening")))
        self.match("m1", self.talents, events=["AdaptiveHardening", "SidescrapeGear"])
        found = server.answer(self.store, "/api/match", {"id": ["m1"]})
        mine = found["loadout"]
        self.assertEqual(mine["matched_build"]["name"], "Exact")
        # A later effect counts only when the matched build has that component.
        self.assertEqual([c["key"] for c in mine["components"]], ["AdaptiveHardening", "RedirectorGear"])
        self.assertEqual(([s["key"] for s in mine["shells"]], mine["keystone"]["key"]), (["HighExplosive", "Mobility"], self.keystone.split(".")[-1]))
        review = found["review"]
        self.assertEqual((review["phase_start"], review["team_alive"][1][-1], len(review["my_stats_over_time"])), (16.0, [100.0, 7], 1))
        me, foe = sorted(found["players"], key=lambda p: p["name"] != "Me")
        self.assertEqual((me["damage_taken"], me["shells"], len(foe["talents"])), (1200, ["High Explosive", gamedata.part_name(None, "shell", "Mobility")], 1))
        self.assertTrue(set(me["talents"]))  # your own talents now come from the replay
        # Shells never show up among the parts whose win rates are compared.
        self.assertFalse([p for p in analytics.builds(self.store.db, "Ram")["components"] + analytics.builds(self.store.db, "Ram")["talents"]
                          if p["part"] == "Impact"])


class Storage(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_old_databases_gain_the_damage_taken_column(self):
        import sqlite3
        path = self.root / "old.db"
        db = sqlite3.connect(path)
        db.execute("CREATE TABLE match_players (match_id TEXT NOT NULL, name TEXT NOT NULL, steam_id TEXT, clan TEXT, team INTEGER,"
                   " party_id TEXT, tank TEXT, main_talent TEXT, kills INTEGER, damage INTEGER, blocked INTEGER, assist INTEGER,"
                   " PRIMARY KEY (match_id, name))")
        db.close()
        store = Store(path)
        self.addCleanup(store.close)
        self.assertIn("damage_taken", {r["name"] for r in store.db.execute("PRAGMA table_info(match_players)")})

    def test_a_short_copy_of_a_saved_match_is_recorded_but_not_read(self):
        store = Store(self.root / "t.db")
        self.addCleanup(store.close)
        archive, demos = self.root / "a", self.root / "Demos"
        archive.mkdir()
        demos.mkdir()
        big = archive / ("b" * 64 + ".replay")
        big.write_bytes(struct.pack("<I", importer.MAGIC) + b"x" * 1000)
        match = {"match_id": "m", "started_at": None, "duration_s": 300, "game_version": 1, "map": "Core", "mode": "Standard",
                 "winning_team": 0, "status": "complete", "warnings": [], "players": [], "deaths": []}
        store.save_match("b" * 64, big, extract.EXTRACTOR_VERSION, match)
        small = demos / "TyrReplay1.replay"
        small.write_bytes(struct.pack("<I", importer.MAGIC) + b"y" * 10)
        os.utime(small, (time.time() - 60,) * 2)
        reads = []
        result = list(importer.import_folder(store, demos, archive, read=lambda p: reads.append(p), peek=lambda p: "m"))
        self.assertEqual(([r[1]["status"] for r in result], reads), (["skipped"], []))
        self.assertEqual(store.db.execute("SELECT COUNT(*) FROM replays WHERE error IS NULL AND match_id = 'm'").fetchone()[0], 2)
        # Reprocessing also leaves it alone, but still reads the full one.
        store.db.execute("UPDATE replays SET extractor_version = 0")
        store.db.commit()
        done = list(importer.reprocess(store, archive, read=lambda p: {**match, "players": []}))
        self.assertEqual(sorted(r["status"] for _, r in done), ["complete", "skipped"])


class Telemetry(unittest.TestCase):
    def test_pings_disconnects_zones_callouts_and_tag_edges(self):
        tbl = {
            **TABLE,
            500: "Gameplay.Vision.Spotted",
            501: "Ammunition.Cooldown",
            502: "Ability.CommanderAbility.Cooldown",
            503: "Gameplay.Module.Track.Damaged",
            504: "Gameplay.Ping.Core",
        }
        tags_list = lambda ids: Bits().int(len(ids), 5)
        def pack_tags(ids):
            b = Bits().int(len(ids), 5)
            for i in ids:
                b.bit(1).packed(i)
            p, n = b.done()
            return n, p

        p_tag, p_bits = Bits().bit(1).packed(504).done()
        i_bytes, i_bits = Bits().packed(10).done()
        state = SimpleNamespace(
            player_identity={
                "1": {"class": "BP_TyrPlayerState_C", "name": "Alice", "actorGuid": 10},
                "2": {"class": "BP_PlayerRecord_C", "name": "Alice", "actorGuid": 20},
                "3": {"class": "BP_PlayerRecord_C", "name": "Bob", "actorGuid": 21},
            },
            groups_by_path={},
            team_info={1: {"teamId": 0, "health": [[0.0, 10000], [50.0, 8200]]},
                       2: {"teamId": 1, "health": [[0.0, 10000], [50.0, 9100]]}},
            raw_prop_samples={
                ("BP_TyrPlayerState_C", "CompressedPing"): [
                    (1.0, 0, 10, 8, bytes([15])),
                    (2.0, 0, 10, 8, bytes([25])),
                ],
                ("BP_PlayerRecord_C", "ConnectionState"): [
                    (0.5, 0, 20, 8, bytes([1])),
                    (40.0, 0, 20, 8, bytes([2])),
                    (80.0, 0, 21, 8, bytes([2])),
                ],
                ("BP_TyrPingWheelActor_C", "PingTag"): [(30.0, 0, 99, p_bits, p_tag)],
                ("BP_TyrPingWheelActor_C", "InstigatorPlayerState"): [(29.9, 0, 99, i_bits, i_bytes)],
                ("BP_HealZone_C", "bIsOnCooldown"): [(60.0, 0, 70, 1, bytes([1])), (65.0, 0, 70, 1, bytes([1])), (240.0, 0, 70, 1, bytes([0])), (250.0, 0, 70, 1, bytes([1]))],
                ("TyrAbilitySystemComponent", "MinimalReplicationTags"): [
                    (10.0, 0, 10, *pack_tags([500, 501])),
                    (20.0, 0, 10, *pack_tags([502, 503])),
                    (30.0, 0, 10, *pack_tags([500])),
                ],
            },
        )
        match = {"deaths": [{"victim": "Bob", "t": 70.0}], "duration_s": 100.0}
        tel = detail.collect_telemetry(DECODER, state, match, tbl)
        self.assertEqual(tel["pings"]["Alice"], {"min": 60, "avg": 80.0, "max": 100, "samples": 2})
        self.assertEqual(tel["disconnects"], [{"player": "Alice", "t": 40.0, "alive": True}, {"player": "Bob", "t": 80.0, "alive": False}])
        self.assertEqual(tel["ping_wheel"], [{"t": 30.0, "player": "Alice", "tag": "Core"}])
        self.assertEqual(tel["zones"], [{"t": 60.0, "kind": "heal", "x": None, "y": None, "ready": 240.0}, {"t": 250.0, "kind": "heal", "x": None, "y": None, "ready": None}])
        self.assertEqual(tel["player_events"]["Alice"], {
            "spotted_count": 2, "spotted_s": 80.0, "first_spotted_s": 10.0, "alive_s": 100.0,
            "reloads": 1, "abilities": 1, "track_breaks": 1, "gun_breaks": 0, "fires": 0, "flips": 0,
        })
        self.assertEqual(tel["team_health"]["0"], [[0.0, 10000], [50.0, 8200]])

    def test_titles_deployables_turret_dispersion_and_game_constants(self):
        tbl = {
            **TABLE,
            600: "Services.Profiles.Titles.SlowMaster",
            601: "Gameplay.Turret.ControlState.HoldAim",
        }
        t_bytes, t_bits = Bits().bit(1).packed(600).done()
        tc_bytes, tc_bits = Bits().bit(1).packed(601).done()
        g_bytes, g_bits = Bits().packed(99).done()
        state = SimpleNamespace(
            player_identity={
                "1": {"class": "BP_TyrPlayerState_C", "name": "Alice", "actorGuid": 10},
                "2": {"class": "BP_PlayerRecord_C", "name": "Alice", "actorGuid": 20},
            },
            avatar_links=[(0.0, 10, 99)],
            groups_by_path={},
            team_info={},
            channel_opens=[{"time": 10.0, "actorGuid": 501, "archetypePath": "Default__BP_AbilityBush_C", "location": (100.0, 200.0, 0.0)},
                           {"time": 20.0, "actorGuid": 502, "archetypePath": "Default__BP_AbilityBush_C", "location": (300.0, 200.0, 0.0)}],
            channel_closes=[],
            raw_prop_samples={
                ("BP_PlayerRecord_C", "PlayerTitle"): [(1.0, 0, 20, t_bits, t_bytes)],
                ("BP_PlayerRecord_C", "PlayerTitleMasteryLevel"): [(1.0, 0, 20, 32, struct.pack("<i", 27))],
                ("BP_AbilityBush_C", "Instigator"): [(10.0, 0, 501, g_bits, g_bytes), (20.0, 0, 502, g_bits, g_bytes)],
                ("BPC_TurretBaseComponent_C", "TurretControlStateTag"): [(5.0, 0, 77, tc_bits, tc_bytes)],
                ("BPC_ShellFiringComponent_C", "CurrentShotDispersion"): [
                    (1.0, 0, 88, 32, struct.pack("<f", 0.2)),
                    (2.0, 0, 88, 32, struct.pack("<f", 0.4)),
                ],
                ("BPC_ShellFiringComponent_C", "bIsPreciseDispersion"): [(2.0, 0, 88, 1, bytes([1]))],
                ("BP_TyrGameState_C", "MaxSpottingTime"): [(0.0, 0, 1, 32, struct.pack("<f", 0.1))],
                ("BP_TyrGameState_C", "MaxCamoValue"): [(0.0, 0, 1, 32, struct.pack("<f", 80.0))],
            },
        )
        tel = detail.collect_telemetry(DECODER, state, {"deaths": [], "duration_s": 100.0}, tbl)
        self.assertEqual(tel["titles"], {"Alice": {"title": "SlowMaster", "mastery": 27}})
        self.assertEqual(tel["deployables"], {"Alice": {"bush": 2}})
        self.assertEqual(tel["turret_states"], {"HoldAim": 1})
        self.assertEqual(tel["dispersion"], {"min": 0.2, "avg": 0.3, "max": 0.4, "samples": 2, "precise_events": 1})
        self.assertEqual(tel["game_constants"], {"max_spot_s": 0.1, "max_camo": 80.0})


def moved(x, y):
    """A movement payload for FakeMovement: two floats, in the decoder's metres for these actors."""
    return 64, struct.pack("<ff", x, y)


class FakeMovement:
    """The real bit reader; movement read back from moved() instead of the game's format."""
    BitReader = DECODER.BitReader

    @staticmethod
    def try_decode_rep_movement(payload, bits):
        x, y = struct.unpack("<ff", payload)
        return [{"loc": (x, y, 0.0)}]


class AbilitiesAndShots(unittest.TestCase):
    """Positions of zones, ability actors and shells, in the shapes seen in real replays."""

    def state(self, samples, opens=(), closes=(), links=()):
        return SimpleNamespace(
            player_identity={"1": {"class": "BP_TyrPlayerState_C", "name": "Alpha", "actorGuid": 10},
                             "2": {"class": "BP_TyrPlayerState_C", "name": "Bravo", "actorGuid": 11},
                             "3": {"class": "BP_TyrPlayerState_C", "name": "Charlie", "actorGuid": 12}},
            avatar_links=list(links), groups_by_path={}, team_info={}, raw_prop_samples=samples,
            channel_opens=list(opens), channel_closes=list(closes))

    def test_zone_sites_are_scaled_up_and_events_use_them(self):
        state = self.state({("BP_AmmunitionZone_C", "ReplicatedMovement"): [(0.0, 0, 70, *moved(-56.8, 78.7))],
                            ("BP_AbilityResourceZone_C", "ReplicatedMovement"): [(0.0, 0, 71, *moved(98.4, -118.5))],
                            ("BP_AmmunitionZone_C", "bIsOnCooldown"): [(57.6, 0, 70, 1, bytes([1]))]})
        sites = detail.collect_zone_sites(FakeMovement, state)
        self.assertEqual(sorted(sites.values()), [("ability", 9840, -11850), ("ammo", -5680, 7870)])
        self.assertEqual(detail.collect_zone_events(FakeMovement, state, sites), [{"t": 57.6, "kind": "ammo", "x": -5680, "y": 7870, "ready": None}])

    def test_bubble_smoke_and_bush(self):
        pawn, owner = Bits().packed(99).done(), Bits().packed(10).done()
        state = self.state(
            {("BP_ForcePush_C", "Instigator"): [(83.5, 0, 824, owner[1], owner[0])],
             ("BP_ForcePush_C", "Duration"): [(83.5, 0, 824, 64, struct.pack("<d", 15.0))],
             ("BP_AbilityBush_C", "Instigator"): [(126.5, 0, 1120, pawn[1], pawn[0]), (126.5, 0, 1122, pawn[1], pawn[0])]},
            opens=[{"time": 83.5, "actorGuid": 824, "archetypePath": "Default__BP_ForcePush_C", "location": (34969.0, 30487.0, 0.0)},
                   {"time": 27.5, "actorGuid": 548, "archetypePath": "Default__BP_SmokeWall_C", "location": (12988.0, 69915.0, 0.0)},
                   {"time": 126.5, "actorGuid": 1120, "archetypePath": "Default__BP_AbilityBush_C", "location": (-6430.0, 32602.0, 0.0)},
                   {"time": 126.5, "actorGuid": 1122, "archetypePath": "Default__BP_AbilityBush_C", "location": (-6580.0, 32032.0, 0.0)}],
            closes=[{"time": 84.0, "actorGuid": 824, "reason": "Dormancy"}, {"time": 52.5, "actorGuid": 548, "reason": "TearOff"},
                    {"time": 127.0, "actorGuid": 1120, "reason": "Dormancy"}],
            links=[(0.0, 11, 99)])
        players = [{"name": "Alpha", "tank": "Slow", "track": []}, {"name": "Bravo", "tank": "Bush", "track": []},
                   {"name": "Charlie", "tank": "Sentinel", "track": [(27.0, 20000, 60000), (28.0, 20000, 60000)]}]
        tel = detail.collect_telemetry(FakeMovement, state, {"deaths": [], "duration_s": 200.0, "players": players}, TABLE)
        self.assertEqual(tel["abilities"], [
            {"kind": "smoke", "t": 27.5, "end": 52.5, "x": 12988, "y": 69915, "player": "Charlie", "likely": True, "z": 0},
            {"kind": "bubble", "t": 83.5, "end": 98.5, "x": 34969, "y": 30487, "player": "Alpha", "likely": False, "z": 0},
            {"kind": "bush", "t": 126.5, "end": None, "x": -6580, "y": 32032, "player": "Bravo", "likely": False, "z": 0},
            {"kind": "bush", "t": 126.5, "end": None, "x": -6430, "y": 32602, "player": "Bravo", "likely": False, "z": 0}])
        self.assertEqual(tel["deployables"], {"Charlie": {"smoke": 1}, "Alpha": {"bubble": 1}, "Bravo": {"bush": 1}})

    def test_a_ramp_is_kept_once_and_does_not_end_when_it_goes_quiet(self):
        ramp = lambda t, guid, x: {"time": t, "actorGuid": guid, "archetypePath": "Default__BP_LaunchRamp_C", "location": (x, 7860.0, 161.0), "rotation": (20.1, -194.1, 371.0)}
        phase = {**ramp(137.4, 9, 4032.0), "archetypePath": "Default__BP_LaunchRamp_PhaseIn_C"}
        team = lambda guid, t: (t, 0, guid, 32, struct.pack("<i", 1))
        state = self.state({("BP_LaunchRamp_C", "TeamId"): [team(40, 138.2), team(41, 200.0)]},
                           opens=[phase, ramp(138.2, 40, 4032.0), ramp(146.8, 40, 4032.0), ramp(200.0, 41, 90000.0)],
                           closes=[{"time": 138.4, "actorGuid": 40, "reason": "Dormancy"}, {"time": 147.0, "actorGuid": 40, "reason": "Dormancy"},
                                   {"time": 173.7, "actorGuid": 40, "reason": "Destroyed"}, {"time": 200.3, "actorGuid": 41, "reason": "Dormancy"}])
        rangers = [{"name": "Alpha", "team": 1, "tank": "Ranger"}, {"name": "Bravo", "team": 0, "tank": "Ranger"}]
        first, second = detail.collect_abilities(FakeMovement, state, {}, {}, rangers)
        self.assertEqual((first["kind"], first["t"], first["end"], first["yaw"], first["pitch"], first["roll"]), ("ramp", 138.2, 173.7, 165.9, 20.1, 11.0))
        self.assertEqual((first["player"], first["likely"]), ("Alpha", True))   # the only Ranger on that team
        self.assertEqual((second["t"], second["end"]), (200.0, None))
        both = detail.collect_abilities(FakeMovement, state, {}, {}, [*rangers, {"name": "Charlie", "team": 1, "tank": "Ranger"}])
        self.assertIsNone(both[0]["player"])

    def test_a_rook_wall_stays_until_the_game_destroys_it(self):
        wall = lambda t, guid, x, z=0.0: {"time": t, "actorGuid": guid, "archetypePath": "Default__BP_EngineerWall_C", "location": (x, 500.0, z), "rotation": (0.0, 90.0, 0.0)}
        phase = {**wall(50.0, 9, 100.0), "archetypePath": "Default__BP_Engineer_Wall_PhaseIn_C"}
        state = self.state({("BP_EngineerWall_C", "TeamId"): [(53.0, 0, 40, 32, struct.pack("<i", 0)), (70.0, 0, 41, 32, struct.pack("<i", 0))]},
                           opens=[phase, wall(53.0, 40, 100.0), wall(60.0, 40, 100.0), wall(70.0, 41, 100.0, 180.0)],
                           closes=[{"time": 53.4, "actorGuid": 40, "reason": "Dormancy"}, {"time": 60.4, "actorGuid": 40, "reason": "Dormancy"},
                                   {"time": 194.0, "actorGuid": 40, "reason": "Destroyed"}, {"time": 70.4, "actorGuid": 41, "reason": "Dormancy"}])
        low, high = detail.collect_abilities(FakeMovement, state, {}, {}, [{"name": "Alpha", "team": 0, "tank": "Wall"}, {"name": "Bravo", "team": 0, "tank": "Ranger"}])
        self.assertEqual((low["kind"], low["t"], low["end"], low["yaw"], low["player"], low["likely"]), ("wall", 53.0, 194.0, 90.0, "Alpha", True))
        self.assertEqual((high["end"], high["z"]), (None, 180))   # stacked on the first, and never taken down

    def test_a_burned_bush_is_one_bush_that_ends(self):
        # Fire has the game send the bush once more, then destroy it. One nobody burned stays.
        bush = lambda t, guid, x: {"time": t, "actorGuid": guid, "archetypePath": "Default__BP_AbilityBush_C", "location": (x, 500.0, 0.0)}
        state = self.state({}, opens=[bush(51.7, 40, 100.0), bush(51.7, 41, 9000.0), bush(59.4, 40, 100.0)],
                           closes=[{"time": 52.1, "actorGuid": 40, "reason": "Dormancy"}, {"time": 52.1, "actorGuid": 41, "reason": "Dormancy"},
                                   {"time": 59.9, "actorGuid": 40, "reason": "Dormancy"}, {"time": 60.4, "actorGuid": 40, "reason": "Destroyed"}])
        found = detail.collect_abilities(FakeMovement, state, {}, {})
        self.assertEqual([(a["x"], a["t"], a["end"]) for a in found], [(100, 51.7, 60.4), (9000, 51.7, None)])

    def test_burned_ground(self):
        zone = lambda t, guid: {"time": t, "actorGuid": guid, "archetypePath": "Default__BP_BurnZoneLingering_C", "location": (500.0, 600.0, 70.0)}
        state = self.state({("BP_BurnZoneLingering_C", "ExplosionRadius"): [(68.3, 0, 880, 32, struct.pack("<f", 1200.0))]},
                           opens=[zone(68.3, 880), zone(150.0, 881)],
                           closes=[{"time": 68.8, "actorGuid": 880, "reason": "Dormancy"}, {"time": 98.3, "actorGuid": 880, "reason": "Destroyed"},
                                   {"time": 150.4, "actorGuid": 881, "reason": "Dormancy"}])
        mortar = {"kind": "mortar", "t": 64.3, "end": 68.3, "x": 500, "y": 601, "player": "Alpha"}
        self.assertEqual(detail.collect_burns(FakeMovement, state, {}, {}, [mortar]), [
            {"t": 68.3, "end": 98.3, "x": 500, "y": 600, "z": 70, "radius": 1200, "player": "Alpha"},
            {"t": 150.0, "end": None, "x": 500, "y": 600, "z": 70, "radius": None, "player": None}])   # it never went out, and nothing says who lit it

    def test_a_stuck_missile_only_goes_off_when_the_game_says_so(self):
        glom = lambda t, guid, x: {"time": t, "actorGuid": guid, "archetypePath": "Default__BP_MissileAttached_C", "location": (x, 0.0, 200.0)}
        state = self.state({}, opens=[glom(74.4, 1, 1000.0), glom(80.0, 2, 90000.0), glom(90.0, 3, 1000.0)],
                           closes=[{"time": 75.0, "actorGuid": 1, "reason": "Dormancy"}, {"time": 78.82, "actorGuid": 1, "reason": "Destroyed"},
                                   {"time": 81.0, "actorGuid": 2, "reason": "Dormancy"}, {"time": 97.0, "actorGuid": 3, "reason": "Destroyed"}])
        players = [{"name": "Bravo", "track": [(74.0, 1300, 0), (91.0, 1300, 0)]}, {"name": "Charlie", "track": [(74.0, 50000, 0), (91.0, 50000, 0)]}]
        cues = [(74.6, "Bravo", "Missile.OnHit"), (78.7, "Alpha", "Missile.Pop"), (80.1, "Charlie", "Missile.OnHit"), (90.1, "Bravo", "Missile.OnHit")]
        flown = [{"t": 72.0, "end": 74.4, "x1": 1050, "y1": 0, "owner": "Alpha", "team": 1}]
        shot, waiting, gone = detail.collect_gloms(FakeMovement, state, {}, {}, players, cues, flown)
        self.assertEqual((shot["t"], shot["end"], shot["popped"], shot["on"], shot["owner"], shot["team"]), (74.4, 78.8, True, "Bravo", "Alpha", 1))
        self.assertEqual((waiting["end"], waiting["popped"], waiting["on"]), (None, False, None))   # on the ground, and still there; the tank the cue names is far off
        self.assertEqual((gone["end"], gone["popped"], gone["on"]), (97.0, False, "Bravo"))         # it went with the tank, no blast

    def test_smoke_with_two_tricera_far_away_stays_unknown(self):
        state = self.state({}, opens=[{"time": 30.0, "actorGuid": 5, "archetypePath": "Default__BP_SmokeWall_C", "location": (0.0, 0.0, 0.0)}])
        far = lambda name: {"name": name, "tank": "Sentinel", "track": [(30.0, 50000, 0)]}
        found = detail.collect_abilities(FakeMovement, state, {}, {}, [far("Alpha"), far("Bravo")])
        self.assertEqual((found[0]["player"], found[0]["likely"]), (None, False))

    def test_shells_are_followed_and_traced_back_to_their_gun(self):
        rows = [(40.31, 0, 530, *moved(110, 0)), (40.35, 0, 530, *moved(140, 0)), (40.40, 0, 530, *moved(180, 0)),
                (40.43, 0, 530, *moved(180, 0)), (41.5, 0, 530, *moved(5, 5))]
        state = self.state({("BP_Ammunition_Standard_C", "ReplicatedMovement"): rows},
                           opens=[{"time": 40.3, "actorGuid": 530, "archetypePath": "Default__BP_Ammunition_Standard_C", "location": (11000.0, 0.0, 0.0)},
                                  {"time": 11.4, "actorGuid": 522, "archetypePath": "Default__BP_Ammunition_Standard_C", "location": (9910.0, 3463.0, 0.0)}],
                           closes=[{"time": 41.0, "actorGuid": 530, "reason": "Dormancy"}, {"time": 14.0, "actorGuid": 522, "reason": "Dormancy"}])
        players = [{"name": "Alpha", "track": [(40.0, 2000, 100), (41.0, 2000, 100)]},   # on the line behind the shell
                   {"name": "Bravo", "track": [(40.0, 2000, 9000), (41.0, 2000, 9000)]},  # far off it
                   {"name": "Charlie", "track": [(40.0, 30000, 0), (41.0, 30000, 0)]}]    # ahead of it
        shots = detail.collect_shots(FakeMovement, state, {}, {}, players)
        self.assertEqual(shots, [{"t": 40.31, "end": 40.4, "x0": 11000, "y0": 0, "x1": 18000, "y1": 0,
                                  "ammo": "Standard", "by": "Alpha", "exact": False,
                                  "z0": 0, "z1": 0, "z_max": 0, "z_mid": 0, "arc_m": 0.0, "dist_m": 70.0}])
        players[1]["track"] = [(40.0, 3000, -200), (41.0, 3000, -200)]  # two tanks on the line: nobody
        self.assertIsNone(detail.collect_shots(FakeMovement, state, {}, {}, players)[0]["by"])

    def test_timelines(self):
        seq = {"Alpha": [(10.0, {"Gameplay.Vision.Spotted", "Ammunition.Cooldown"}), (12.0, {"Gameplay.Vision.Spotted"}),
                         (20.0, {"Ability.CommanderAbility.Cooldown"}), (30.0, {"Gameplay.Vision.Spotted"})]}
        self.assertEqual(detail.collect_timelines(seq, [{"victim": "Alpha", "t": 50.0}], 100.0),
                         {"Alpha": {"spotted": [[10.0, 20.0], [30.0, 50.0]], "abilities": [20.0], "reloads": [10.0]}})


if __name__ == "__main__":
    unittest.main()
