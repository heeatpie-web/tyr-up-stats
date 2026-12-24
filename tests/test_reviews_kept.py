import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tyr_tracker import analytics
from tyr_tracker.store import Store


class ReviewsKept(unittest.TestCase):
    """Matches worked out once stay quick to open again, without all of them lying unpacked in memory."""

    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.store = Store(Path(self.folder.name) / "t.db")
        self.addCleanup(self.store.close)
        with self.store.db as db:
            db.execute("PRAGMA foreign_keys = OFF")
        self.ids = [f"m{i}" for i in range(analytics._MAX_OPEN + 10)]
        for i in self.ids:
            self.store.db.execute("INSERT INTO matches (match_id, replay_sha256, status, warnings) VALUES (?, ?, 'complete', '[]')", (i, i))
        self.store.db.commit()
        for kept in (analytics._reviews, analytics._open):
            kept.clear()
            self.addCleanup(kept.clear)
        self.made = []

    def work_out(self, db, me, match_id, row):
        self.made.append(match_id)
        return {"id": match_id, "track": [[0.5, 1.25, None], [2, -3.5, True]], "by": {1: "one"}, "pair": (1, 2)}

    def test_few_are_unpacked_and_none_is_worked_out_twice(self):
        with mock.patch.object(analytics, "_match", self.work_out):
            first = {i: analytics.match(self.store.db, "me", i, shared=True) for i in self.ids}
            self.assertLessEqual(len(analytics._open), analytics._MAX_OPEN)
            self.assertTrue(all(isinstance(v, bytes) for v in analytics._reviews.values()))
            again = {i: analytics.match(self.store.db, "me", i, shared=True) for i in self.ids}
        self.assertEqual(again, first)
        self.assertEqual(self.made, self.ids)

    def test_the_last_match_is_handed_out_as_it_is(self):
        with mock.patch.object(analytics, "_match", self.work_out):
            one = analytics.match(self.store.db, "me", "m0", shared=True)
            self.assertIs(analytics.match(self.store.db, "me", "m0", shared=True), one)


if __name__ == "__main__":
    unittest.main()
