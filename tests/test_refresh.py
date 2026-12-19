"""Tests for the refresh button and the watcher waking early for a finished replay."""
import os
import struct
import tempfile
import time
import unittest
from pathlib import Path

from tyr_tracker import __main__ as cli, importer, server
from tyr_tracker.store import Store

NOW = time.time()  # real time: import_folder compares file times with the clock


class WakeReasonTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.demos = Path(tmp.name) / "Demos"
        self.demos.mkdir()
        self.seen, self.woke = {}, {}

    def replay(self, name, age, size=64):
        path = self.demos / name
        path.write_bytes(struct.pack("<I", importer.MAGIC) + b"\0" * (size - 4))
        os.utime(path, (NOW - age, NOW - age))
        return path

    def reason(self, last_pass=NOW - 100, requested=None):
        return importer.wake_reason(self.demos, self.seen, self.woke, last_pass, requested, now=NOW)

    def test_refresh_newer_than_the_last_pass_wakes(self):
        self.assertEqual(self.reason(last_pass=NOW - 10, requested=NOW - 5), "refresh")

    def test_refresh_older_than_the_last_pass_does_not(self):
        self.assertIsNone(self.reason(last_pass=NOW - 5, requested=NOW - 10))
        self.assertIsNone(self.reason(requested=None))

    def test_new_settled_replay_wakes_once(self):
        self.replay("a.replay", age=importer.WAKE_SETTLE + 1)
        self.assertEqual(self.reason(), "replay")
        self.assertIsNone(self.reason())  # remembered in `woke`, e.g. it never copies

    def test_replay_still_being_written_waits(self):
        path = self.replay("a.replay", age=3)
        self.assertIsNone(self.reason())
        os.utime(path, (NOW - importer.WAKE_SETTLE, NOW - importer.WAKE_SETTLE))
        self.assertEqual(self.reason(), "replay")

    def test_settle_is_longer_than_archive_waits(self):
        self.assertGreater(importer.WAKE_SETTLE, importer.SETTLE_SECONDS)

    def test_replay_the_importer_already_copied_does_not_wake(self):
        path = self.replay("a.replay", age=60)
        self.seen[path.name] = importer._stamp(path)
        self.assertIsNone(self.reason())

    def test_stub_wakes_once_then_its_finished_file_wakes_again(self):
        archive_dir = self.demos.parent / "replays"
        stub = self.replay("a.replay", age=60, size=32)
        self.assertEqual(self.reason(), "replay")

        class NoReplays:  # stands in for the store: nothing read yet
            has_replay = staticmethod(lambda sha: False)
            fuller_copy = staticmethod(lambda *args: False)
            save_failure = save_match = save_skipped = staticmethod(lambda *args: None)

        # The pass: the stub decodes as unfinished, its copy is dropped, and `seen` keeps its stamp.
        results = list(importer.import_folder(NoReplays(), self.demos, archive_dir, seen=self.seen,
                                              read=lambda path: {}, peek=lambda path: None))
        self.assertEqual([r["status"] for _, r in results], ["unfinished"])
        self.assertIn(stub.name, self.seen)
        self.assertIsNone(self.reason())  # no endless passes for the stub
        self.replay("a.replay", age=importer.WAKE_SETTLE + 1, size=4096)  # the match ended
        self.assertEqual(self.reason(), "replay")

    def test_file_that_is_not_a_replay_wakes_only_once(self):
        path = self.demos / "b.replay"
        path.write_bytes(b"nope")
        os.utime(path, (NOW - 60, NOW - 60))
        self.assertEqual(self.reason(), "replay")
        self.assertIsNone(self.reason())

    def test_missing_demos_folder(self):
        self.demos.rmdir()
        self.assertIsNone(self.reason())


class WaitTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / "Demos").mkdir()
        self.store = Store(self.root / "tyr.db")
        self.addCleanup(self.store.close)
        self.clock = [NOW]
        self.slept = []

    def sleep(self, seconds):
        self.slept.append(seconds)
        self.clock[0] += seconds

    def wait(self, seconds, last_pass=NOW, on_step=None):
        def sleep(s):
            self.sleep(s)
            if on_step:
                on_step(len(self.slept))
        return cli.wait(self.store, self.root / "Demos", {}, {}, last_pass, seconds, sleep=sleep, clock=lambda: self.clock[0])

    def test_sleeps_the_whole_interval_in_short_steps(self):
        self.assertIsNone(self.wait(120))
        self.assertAlmostEqual(sum(self.slept), 120)
        self.assertTrue(all(s <= cli.WAKE_STEP for s in self.slept))

    def test_refresh_request_ends_the_wait_early(self):
        def click(step):
            if step == 3:
                self.store.set_setting("refresh_requested", repr(self.clock[0]))
        self.assertEqual(self.wait(120, on_step=click), "refresh")
        self.assertEqual(len(self.slept), 3)

    def test_request_from_before_the_pass_is_ignored(self):
        self.store.set_setting("refresh_requested", repr(NOW - 30))
        self.assertIsNone(self.wait(10))

    def test_finish_refresh_keeps_a_newer_request(self):
        self.store.set_setting("refresh_requested", "1.0")
        cli.finish_refresh(self.store, "1.0")
        self.assertEqual(self.store.setting("refresh_requested"), "")
        self.store.set_setting("refresh_requested", "2.0")
        cli.finish_refresh(self.store, "1.0")  # clicked again during the pass
        self.assertEqual(self.store.setting("refresh_requested"), "2.0")

    def test_requested_at(self):
        self.assertEqual(cli.requested_at("12.5"), 12.5)
        self.assertIsNone(cli.requested_at(""))
        self.assertIsNone(cli.requested_at("junk"))


class RefreshRouteTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.store = Store(self.root / "tyr.db")
        self.addCleanup(self.store.close)
        server._community_forced.update(at=0.0, running=False)
        self.addCleanup(server._community_forced.update, at=0.0, running=False)

    def test_refresh_sets_the_request_and_status_reports_it(self):
        self.store.set_setting("community", "0")  # no network in tests
        before = time.time()
        answer = server.act(self.store, "/api/refresh", {})
        self.assertEqual(answer, {"requested": True, "community": False})
        self.assertGreaterEqual(float(self.store.setting("refresh_requested")), before)
        self.assertTrue(server.status(self.store, None, self.root)["refresh_pending"])
        cli.finish_refresh(self.store, self.store.setting("refresh_requested"))
        self.assertFalse(server.status(self.store, None, self.root)["refresh_pending"])

    def test_community_refetch_is_rate_limited(self):
        jobs = []
        self.assertTrue(server.refresh_community(self.root, now=NOW, start=jobs.append))
        self.assertFalse(server.refresh_community(self.root, now=NOW + 5, start=jobs.append))  # still running
        server._community_forced["running"] = False
        self.assertFalse(server.refresh_community(self.root, now=NOW + 60, start=jobs.append))  # too soon
        self.assertTrue(server.refresh_community(self.root, now=NOW + server.COMMUNITY_FORCE_EVERY, start=jobs.append))
        self.assertEqual(len(jobs), 2)


if __name__ == "__main__":
    unittest.main()
