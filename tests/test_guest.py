"""Other people's replays: readable in the viewer, never part of your own numbers."""
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from tests.test_dashboard import game, player
from tyr_tracker import analytics, guest, importer
from tyr_tracker.server import answer, make_server
from tyr_tracker.store import Store

REPLAY = importer.MAGIC.to_bytes(4, "little") + bytes(range(200))


def theirs(**extra):
    return {**game(7, 1, [player("Friend", "50", 1, damage=4000), player("Foe", "51", 0)]), "recorder": "Friend", "telemetry": {}, **extra}


class Done:
    def poll(self):
        return 0


class Guest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        self.store = Store(self.dir / "tyr.db")
        self.addCleanup(self.store.close)
        self.store.set_setting("me", "1")
        self.store.save_match("a", "p", 1, game(1, 1, [player("Me", "1", 1), player("Foe", "51", 0)]))

    def add(self, match=None):
        sha = guest.keep(self.dir, REPLAY)
        return sha, guest.read(self.dir, sha, extract=lambda path: match or theirs())

    def test_it_opens_from_the_recorders_side(self):
        self.add()
        found = answer(self.store, "/api/match", {"id": ["m7"]})
        self.assertEqual(found["guest"], {"player": "Friend", "you": False})
        self.assertEqual([p["name"] for p in found["players"] if p["me"]], ["Friend"])
        row = answer(self.store, "/api/guest-matches", {})[0]
        self.assertEqual((row["player"], row["won"], row["damage"], row["you"]), ("Friend", True, 4000, False))

    def test_your_own_side_is_shown_when_you_played_in_it(self):
        self.add(theirs(players=[player("Friend", "50", 1), player("Me", "1", 0)]))
        self.assertEqual(answer(self.store, "/api/match", {"id": ["m7"]})["guest"], {"player": "Me", "you": True})

    def test_your_numbers_do_not_change(self):
        paths = [("/api/overview", {}), ("/api/meta-local", {}), ("/api/damage", {}), ("/api/insights", {}), ("/api/builds", {"tank": ["Slow"]}),
                 ("/api/cross", {}), ("/api/compositions", {}), ("/api/shots-analytics", {}), ("/api/settings", {}), ("/api/health", {})]
        look = lambda: [json.dumps(answer(self.store, p, q, self.dir), sort_keys=True, default=str) for p, q in paths]
        before = look()
        self.add()
        self.assertEqual(look(), before)
        self.assertIsNone(analytics.match(self.store.db, "1", "m7"))

    def test_your_own_copy_of_a_match_wins(self):
        self.add(theirs(match_id="m1"))
        self.assertNotIn("guest", answer(self.store, "/api/match", {"id": ["m1"]}))

    def test_only_replays_are_kept(self):
        for data in (b"", b"PK\x03\x04" + bytes(100), REPLAY[:20]):
            with self.assertRaises(ValueError):
                guest.keep(self.dir, data)
        self.assertFalse(guest.exists(self.dir))

    def test_removing_deletes_the_copy_and_nothing_of_yours(self):
        sha, _ = self.add()
        copy = guest.folder(self.dir) / "replays" / f"{sha}.replay"
        self.assertTrue(copy.exists())
        self.assertTrue(guest.remove(self.dir, "m7"))
        self.assertFalse(copy.exists())
        self.assertFalse(guest.remove(self.dir, "m1"))
        self.assertIsNotNone(analytics.match(self.store.db, "1", "m1"))

    def test_a_bad_file_fails_with_its_reason_and_can_be_tried_again(self):
        started = []

        def start(sha):
            started.append(sha)
            guest.read(self.dir, sha, extract=lambda path: 1 / 0)
            return Done()
        jobs = guest.Jobs(self.dir, start)
        state = jobs.add(REPLAY)
        self.assertEqual(state["state"], "failed")
        self.assertIn("ZeroDivisionError", state["error"])
        jobs.add(REPLAY)
        self.assertEqual(len(started), 2)

    def test_a_replay_read_before_opens_at_once(self):
        self.add()
        jobs = guest.Jobs(self.dir, lambda sha: self.fail("read again"))
        self.assertEqual(jobs.add(REPLAY)["match_id"], "m7")

    def test_a_half_written_replay_says_so(self):
        _, result = self.add({"duration_s": 0, "players": []})
        self.assertEqual(result["status"], "failed")

    def test_uploading_needs_the_header_and_a_replay(self):
        server = make_server(self.dir / "tyr.db", 0, self.dir, token="t")
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}/api/guest-replay"

        def send(data, headers):
            try:
                with urllib.request.urlopen(urllib.request.Request(url, data, headers)) as reply:
                    return reply.status, json.loads(reply.read())
            except urllib.error.HTTPError as error:
                body = error.read()
                return error.code, json.loads(body) if body else None
        ok = {"X-Tyr-Up-Stats": "1", "X-Tyr-Token": "t"}
        self.assertEqual(send(REPLAY, {"X-Tyr-Token": "t"})[0], 403)
        self.assertEqual(send(REPLAY, {"X-Tyr-Up-Stats": "1"})[0], 403)
        self.assertEqual(send(b"not a replay at all" * 20, ok), (400, {"error": guest.NOT_A_REPLAY}))
        self.add()
        status, body = send(REPLAY, ok)
        self.assertEqual((status, body["state"], body["match_id"]), (200, "ready", "m7"))


if __name__ == "__main__":
    unittest.main()
