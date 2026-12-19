"""Tests for automatic SQLite backups and tiered retention."""
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path

from tyr_tracker import backup
from tyr_tracker.store import Store


class BackupTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.db_path = self.root / "tyr.db"
        store = Store(self.db_path)
        store.set_setting("me", "76561198000000001")
        store.close()

    def test_create_backup_is_consistent_and_maybe_backup_respects_interval(self):
        now = datetime(2026, 12, 18, 12, 0, 0)
        made = backup.create_backup(self.db_path, now=now)
        self.assertIsNotNone(made)
        target = Path(made["path"])
        self.assertTrue(target.exists())
        check = Store(target, init=False)
        self.addCleanup(check.close)
        self.assertEqual(check.setting("me"), "76561198000000001")

        # Within interval -> skipped.
        self.assertIsNone(backup.maybe_backup(self.db_path, min_interval_hours=6, now=now + timedelta(hours=2)))
        # Past interval -> created.
        later = backup.maybe_backup(self.db_path, min_interval_hours=6, now=now + timedelta(hours=7))
        self.assertIsNotNone(later)
        info = backup.summary(self.db_path)
        self.assertEqual(info["count"], 2)
        self.assertGreater(info["total_bytes"], 0)

    def test_tiered_retention_prunes_old_and_keeps_newest(self):
        now = datetime(2026, 12, 18, 12, 0, 0)
        items = []
        # 10 backups inside the last 24h (only 4 recent kept)
        for h in range(10):
            at = now - timedelta(hours=h)
            items.append({"name": f"tyr-backup-{at.strftime('%Y-%m-%d-%H%M%S')}.db", "at": at, "bytes": 100})
        # 12 daily backups
        for d in range(1, 13):
            at = now - timedelta(days=d)
            items.append({"name": f"tyr-backup-{at.strftime('%Y-%m-%d-%H%M%S')}.db", "at": at, "bytes": 100})
        # 6 older weekly backups (some past 4 weeks)
        for w in range(2, 8):
            at = now - timedelta(weeks=w)
            items.append({"name": f"tyr-backup-{at.strftime('%Y-%m-%d-%H%M%S')}.db", "at": at, "bytes": 100})

        drop = backup.plan_prune(items, now=now)
        kept = {item["name"] for item in items} - {item["name"] for item in drop}
        self.assertIn(items[0]["name"], kept)
        self.assertLessEqual(len(kept), backup.MAX_BACKUPS)
        self.assertGreaterEqual(len(kept), 8)

    def test_failed_integrity_check_raises_and_removes_partial(self):
        import sqlite3
        from unittest import mock

        class FakeSrc:
            def backup(self, dst):
                pass

            def close(self):
                pass

        class FakeDst:
            def execute(self, sql):
                return self

            def fetchone(self):
                return ("corrupt page 1",)

            def close(self):
                pass

        def fake_connect(path, *args, **kwargs):
            if str(path).endswith(".partial"):
                Path(path).write_bytes(b"bad")
                return FakeDst()
            return FakeSrc()

        with mock.patch("tyr_tracker.backup.sqlite3.connect", side_effect=fake_connect):
            with self.assertRaises(sqlite3.DatabaseError):
                backup.create_backup(self.db_path)
        self.assertEqual(list((self.root / "backups").glob("*.partial")), [])


if __name__ == "__main__":
    unittest.main()
