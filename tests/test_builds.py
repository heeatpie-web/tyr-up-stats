import tempfile
from datetime import datetime, timedelta
import unittest
from pathlib import Path
from unittest import mock

from tyr_tracker import analytics, buildcode, builds, gamedata, server
from tyr_tracker.store import Store

KIT = ["VulnBreaker", "ShellCharger"]


def sample(name="Test", points=None):
    first = gamedata.catalog()["trees"]["Slow"]["nodes"][0]
    return builds.make_code("Slow", name, KIT, ["Standard", "HighExplosive"], points or {first["talent"]: 1})


@unittest.skipUnless(gamedata.catalog()["tanks"], "game data submodule is missing")
class Builds(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Store(Path(temp.name) / "t.db")
        self.addCleanup(self.store.close)

    def test_code_round_trip_keeps_everything(self):
        for name in ("Plain", "Größe 战车"):
            code = sample(name)
            build = builds.describe(code)
            self.assertEqual((build["tank"], build["name"], build["components"], build["points"], build["problems"]),
                             ("Slow", name, KIT, 1, []))
            self.assertEqual(buildcode.decode(buildcode.encode(buildcode.decode(code))), buildcode.decode(code))

    def test_limits_come_from_each_tanks_own_tree(self):
        for tank, tree in gamedata.catalog()["trees"].items():
            for node in tree["nodes"]:
                code = builds.make_code(tank, "Limit", KIT, ["Standard", "HighExplosive"], {node["talent"]: node["max"]})
                self.assertEqual(builds.describe(code)["problems"], [], node)
                over = buildcode.decode(code)
                over["talents"] = [(tag, points + 1) for tag, points in over["talents"]]
                self.assertTrue(builds.describe(buildcode.encode(over))["problems"], node)

    def test_damaged_codes_are_refused(self):
        code = sample()
        for bad in ("", "hello", code[:-8], code[:40] + "AAAA" + code[44:], "TYR01_" + "A" * 60):
            with self.assertRaises(buildcode.BadCode):
                buildcode.decode(bad)

    def test_dashes_mangled_by_websites_are_repaired(self):
        self.assertEqual(buildcode.repair("a–b—c"), "a--b---c")

    def test_pasted_message_adds_each_code_once(self):
        text = f"try this: {sample('One')} or\n{sample('Two')} and {sample('One')}"
        self.assertEqual(builds.add(self.store, text), (2, 0, []))
        self.assertEqual(builds.add(self.store, text)[:2], (0, 2))
        self.assertEqual(builds.add(self.store, "nothing here")[0], 0)

    def test_too_many_points_are_refused(self):
        talent = gamedata.catalog()["trees"]["Slow"]["nodes"][0]
        with self.assertRaises(buildcode.BadCode):
            sample(points={talent["talent"]: talent["max"] + 1})

    def test_matches_count_only_while_a_build_is_in_use(self):
        uses = [{"tank": "Slow", "build_id": 1, "since": "2026-12-10T10:00:00"},
                {"tank": "Slow", "build_id": None, "since": "2026-12-10T12:00:00"}]

        def at(time, tank="Slow"):
            return builds.used_in(uses, {"tank": tank, "started_at": f"2026-12-10T{time}"})
        self.assertEqual([at("09:00:00"), at("11:00:00"), at("13:00:00"), at("11:00:00", "Ram")], [None, 1, None, None])

    def test_a_different_keystone_in_the_replay_keeps_a_match_off_the_build(self):
        mains = [n["talent"] for n in gamedata.catalog()["trees"]["Slow"]["nodes"] if n["main"]]
        builds.add(self.store, sample(points={mains[0]: 1}))
        build_id = self.store.db.execute("SELECT id FROM builds").fetchone()[0]
        builds.use(self.store, "9", build_id)
        game = {"tank": "Slow", "started_at": "2099-01-01T00:00:00"}
        games = [{**game, "main_talent": "Gameplay.TalentTree." + mains[0]},
                 {**game, "main_talent": "Gameplay.TalentTree." + mains[1]}, {**game, "main_talent": None}]
        build, = builds.saved(self.store, "9", games, len)
        self.assertEqual((build["detail"]["keystone"], build["record"], build["skipped"]), (mains[0], 2, 1))

    def test_hud_reads_pick_the_saved_build_that_was_played(self):
        def read(ammo, comps, at):
            def box(kind, key):
                others = ["Standard", "Spotting", "Leech"] if kind == "ammo" else ["MicroPlating", "QuickSlot", "VulnBreaker"]
                return {"kind": kind, "scores": [[key, 0.9]] + [[k, 0.5] for k in others if k != key]}
            slots = [box("ammo", a) for a in ammo] + [box("components", c) for c in comps]
            builds.save_hud_read(self.store, at, slots)

        tree = gamedata.catalog()["trees"]["Slow"]["nodes"]
        one = builds.make_code("Slow", "One", ["RedirectorGear", "AdaptiveHardening", "KineticAbsorber"], ["HighExplosive", "Mobility"], {tree[0]["talent"]: 1})
        two = builds.make_code("Slow", "Two", ["RedirectorGear", "AdaptiveHardening", "MicroPlating"], ["HighExplosive", "Mobility"], {tree[0]["talent"]: 1})
        builds.add(self.store, one + " " + two)
        ids = {r["name"]: r["id"] for r in self.store.db.execute("SELECT id, name FROM builds")}
        start = datetime(2099, 1, 1, 12, 0)
        stamp = lambda minutes: (start + timedelta(minutes=minutes)).timestamp() * 1000
        read(["Mobility", "HighExplosive"], ["KineticAbsorber", "RedirectorGear", "AdaptiveHardening"], stamp(1))  # any order
        read(["HighExplosive", "Mobility"], ["QuickSlot", "VulnBreaker", "AdaptiveHardening"], stamp(31))  # an unsaved build
        with self.assertRaises(ValueError):
            builds.save_hud_read(self.store, stamp(2), [{"kind": "ammo", "scores": []}])
        game = lambda minutes: {"tank": "Slow", "started_at": (start + timedelta(minutes=minutes)).isoformat(), "duration_s": 600, "main_talent": None}
        games = [game(0), game(30), game(60)]
        found = {b["name"]: b for b in builds.saved(self.store, "9", games, len)}
        self.assertEqual((found["One"]["record"], found["One"]["from_hud"], found["Two"]["record"]), (1, 1, None))
        reads = [{"at": r["at"], "slots": __import__("json").loads(r["slots"])} for r in self.store.db.execute("SELECT * FROM hud_reads")]
        candidates = [(ids["One"], builds.describe(one)), (ids["Two"], builds.describe(two))]
        self.assertEqual([builds.from_hud(reads, g, candidates) for g in games], [ids["One"], "other", None])

    def test_news_is_told_once_and_not_to_somebody_new(self):
        news = lambda: server.answer(self.store, "/api/settings", {})["whats_new"]
        self.assertIsNone(news(), "nothing to tell with no matches yet")
        with self.store.db as db:
            db.execute("INSERT INTO replays (sha256, archive_path, extractor_version) VALUES ('r', 'r', 1)")
            db.execute("INSERT INTO matches (match_id, replay_sha256, status, warnings) VALUES ('old', 'r', 'complete', '[]')")
        self.assertEqual(news(), "", "used before, never told")
        server.act(self.store, "/api/settings", {"seen_version": "99"})
        self.assertEqual(news(), "")
        server.act(self.store, "/api/settings", {"seen_version": server.__version__})
        self.assertIsNone(news())
        self.store.set_setting("seen_version", "0.5.6")
        self.assertEqual(news(), "0.5.6")

    def test_the_page_keeps_its_address_unless_it_is_taken(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(server, "HOME_PORT", 47999):
            path = Path(folder) / "tyr.db"
            one = server.usual_server(path, 0, None, "a")
            two = server.usual_server(path, 0, None, "b")
            ports = (one.server_port, two.server_port)
            one.server_close(), two.server_close()
            again = server.usual_server(path, 0, None, "c")
            again.server_close()
        self.assertEqual((ports[0], again.server_port), (47999, 47999))
        self.assertNotEqual(ports[1], 47999)

    def test_every_action_through_the_server(self):
        self.store.save_log_matches([{"match_id": "m", "started_at": "2099-01-01T00:00:00", "duration_s": 60, "map": "Core",
                                      "tank": "Slow", "result": "win", "steam_id": "9", "player": "Me"}])

        def do(path, **body):
            return server.act(self.store, path, body)
        self.assertEqual(do("/api/settings", theme="paper", min_games=3, pause_while_playing=True, check_every=60, sound="soft", volume=40),
                         {"theme": "paper", "min_games": 3, "pause_while_playing": True, "check_every": 60, "sound": "soft", "volume": 40, "community": True})
        self.assertEqual(do("/api/settings", check_every=7, pause_while_playing="yes")["check_every"], 60)  # refused, unchanged
        self.assertEqual(do("/api/settings", theme="nope", min_games=0), {"theme": "paper", "min_games": 3, "pause_while_playing": True, "check_every": 60, "sound": "soft", "volume": 40, "community": True})
        with self.assertRaises(ValueError):
            do("/api/me", steam_id="unknown")
        do("/api/me", steam_id="9")
        do("/api/builds/add", text=sample())
        build, = analytics.my_builds(self.store, "9")
        self.assertIsNone(build["record"])
        do("/api/builds/use", id=build["id"])
        build, = analytics.my_builds(self.store, "9")
        self.assertEqual((build["in_use"], build["record"]["wins"]), (True, 1))
        do("/api/builds/stop", tank="Slow")
        self.assertFalse(analytics.my_builds(self.store, "9")[0]["in_use"])
        do("/api/builds/remove", id=build["id"])
        self.assertEqual(analytics.my_builds(self.store, "9"), [])

    def test_images_cannot_leave_their_folders(self):
        self.assertIsNotNone(gamedata.image("components", "vulnbreaker"))
        for kind, name in (("components", "../ammo/standard"), ("..", "LICENSE"), ("components", "nope")):
            self.assertIsNone(gamedata.image(kind, name))


if __name__ == "__main__":
    unittest.main()
