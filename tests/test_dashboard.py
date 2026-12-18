import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from tyr_tracker import analytics
from tyr_tracker.server import make_server
from tyr_tracker.store import Store


def player(name, steam_id, team, tank="Slow", **extra):
    return {"name": name, "steam_id": steam_id, "clan": None, "team": team, "party_id": None, "tank": tank,
            "main_talent": None, "kills": 1, "damage": 1000, "blocked": 0, "assist": 0, **extra}


def game(number, winner, players, deaths=(), status="complete"):
    return {"match_id": f"m{number}", "started_at": f"2026-12-{number:02}T10:00:00", "duration_s": 200,
            "game_version": 1, "map": "Fields", "mode": None, "winning_team": winner, "status": status,
            "warnings": [], "players": players, "deaths": list(deaths)}


class Dashboard(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "t.db"
        self.store = Store(self.path)
        self.addCleanup(self.store.close)
        self.store.set_setting("me", "1")

    def save(self, *matches):
        for m in matches:
            self.store.save_match("sha" + m["match_id"], "p", 1, m)

    def test_unknown_results_and_sandbox_are_not_losses(self):
        mine = [player("Me", "1", 1)]
        self.save(game(1, 1, mine), game(2, None, mine), game(3, 0, mine, status="sandbox"),
                  game(4, None, mine, status="no_scoreboard"))
        total = analytics.overview(self.store.db, "1")["total"]
        self.assertEqual((total["games"], total["wins"], total["losses"], total["unknown"], total["left"]), (3, 1, 0, 2, 1))

    def test_the_log_fills_in_a_result_the_replay_lacks(self):
        mine = [player("Me", "1", 1)]
        self.save(game(5, None, mine, status="no_scoreboard"))
        with self.store.db:
            self.store.db.execute("INSERT INTO log_matches (match_id, started_at, map, tank, result, steam_id) VALUES ('m5', '2026-01-01', 'Fields', 'Slow', 'win', '1')")
        g = analytics.all_games(self.store.db, "1")
        self.assertEqual((len(g), g[0]["won"], g[0]["left"]), (1, True, False))

    def test_teammates_exclude_enemies_and_one_win_ranks_below_many(self):
        for n in range(1, 10):
            extra = [player("Lucky", "4", 1)] if n == 1 else []
            self.save(game(n, 1 if n < 9 else 0, [player("Me", "1", 1), player("Steady", "2", 1), player("Foe", "3", 0), *extra]))
        names = [(p["name"], p["games"]) for p in analytics.teammates(self.store.db, "1")]
        self.assertEqual(names, [("Steady", 9), ("Lucky", 1)])

    def test_builds_are_only_suggested_with_enough_games(self):
        kit = ["CoreAmp", "ShellStabilizer", "VulnBreaker"]
        for n in range(1, 6):
            self.save(game(n, 1, [player("Other", "2", 1, components=kit)]))
            found = analytics.builds(self.store.db, "Slow")
            self.assertEqual(len(found["suggested"]), 3 if n == 5 else 0)
        self.assertEqual(found["components"][1]["label"], "Shell Stabilizer")

    def test_losing_parts_are_never_suggested(self):
        for n in range(1, 10):
            self.save(game(n, 1 if n < 4 else 0, [player("Other", "2", 1, components=["CamoWeb"])]))
        found = analytics.builds(self.store.db, "Slow")
        self.assertEqual((found["components"][0]["games"], found["suggested"]), (9, []))

    def test_death_map_marks_mine_and_skips_unplaced(self):
        self.save(game(1, 1, [player("Me", "1", 1), player("Foe", "3", 0)], [
            {"victim": "Me", "killer": None, "t": 5, "x": 1, "y": 2}, {"victim": "Foe", "killer": "Me", "t": 6, "x": None, "y": None}]))
        deaths = analytics.death_map(self.store.db, "1", "Fields")["deaths"]
        self.assertEqual([(d["x"], d["mine"]) for d in deaths], [(1, True)])

    def test_server_answers_locally_and_refuses_other_hosts(self):
        self.save(game(1, 1, [player("Me", "1", 1)]))
        server = make_server(self.path, port=0, saved=Path("nowhere"))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        with urllib.request.urlopen(base + "/api/overview") as reply:
            self.assertEqual(json.load(reply)["total"]["wins"], 1)
        locked = make_server(self.path, port=0, saved=Path("nowhere"), token="secret")
        threading.Thread(target=locked.serve_forever, daemon=True).start()
        self.addCleanup(locked.server_close)
        self.addCleanup(locked.shutdown)
        other = f"http://127.0.0.1:{locked.server_port}"
        with urllib.request.urlopen(urllib.request.Request(other + "/api/overview", headers={"X-Tyr-Token": "secret"})) as reply:
            self.assertEqual(reply.status, 200)
        with urllib.request.urlopen(urllib.request.Request(other + "/api/overview", headers={"Cookie": "tyr_token=secret"})) as reply:
            self.assertEqual(reply.status, 200)
        for request, status in ((other + "/api/overview", 403), (urllib.request.Request(other + "/api/overview", headers={"X-Tyr-Token": "wrong"}), 403),
                                (urllib.request.Request(base + "/api/me", data=b"{}", headers={"X-Tyr-Up-Stats": "1", "Content-Length": "-1"}), 413),
                                (base + "/api/match?id=none", 404), (base + "/../store.py", 404),
                                (urllib.request.Request(base + "/api/overview", headers={"Host": "evil.example"}), 403)):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(request)
            self.assertEqual(caught.exception.code, status)
            caught.exception.close()


if __name__ == "__main__":
    unittest.main()
