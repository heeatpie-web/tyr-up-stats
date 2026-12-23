"""Personal feedback: only facts, only cited numbers, never a name."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tyr_tracker import coach
from tyr_tracker.store import Store

FACTS = [{"id": "tank.Slow", "text": "Helio: won 60 of 121 matches, 50%, middle damage 1,650"}, {"id": "range", "text": "Middle distance of your hits: 102 m in wins, 81 m in losses"}]
GOOD = {"title": "Range", "text": "Your hits land from 102 m in wins and 81 m in losses.", "try": "Hold one more ridge back.", "tone": "work", "cites": ["range"]}


class Coach(unittest.TestCase):
    def test_a_note_may_only_use_numbers_from_the_facts_it_cites(self):
        self.assertEqual(coach.check([GOOD], FACTS), [])
        self.assertIn("1650", coach.check([{**GOOD, "text": "You deal 1,650."}], FACTS)[0])
        self.assertEqual(coach.check([{**GOOD, "text": "You deal 1650.", "cites": ["tank.Slow"]}], FACTS), [])
        self.assertIn("95", coach.check([{**GOOD, "try": "Stay 95 m away."}], FACTS)[0])
        self.assertIn("cite", coach.check([{**GOOD, "cites": ["made.up"]}], FACTS)[0])
        self.assertIn("tone", coach.check([{**GOOD, "tone": "angry"}], FACTS)[0])
        self.assertTrue(coach.check([], FACTS))
        self.assertTrue(coach.check([{"title": "x"}], FACTS))

    def test_a_note_with_a_name_or_an_id_is_refused(self):
        for text in ("Bravo keeps finding you.", "See 76561198000000001.", "Match 0a1b2c3d-1111."):
            self.assertTrue(any("name or an id" in w for w in coach.check([{**GOOD, "text": text}], FACTS, {"Bravo"})), text)
        self.assertEqual(coach.check([{**GOOD, "text": "Bravery pays.", "cites": ["range"]}], FACTS, {"Brave"}), [])
        self.assertEqual(coach.check([{**GOOD, "text": "Helio is your tank.", "cites": ["tank.Slow"]}], FACTS, {"Helio"}), [])   # a player named after a tank

    def test_notes_are_kept_shown_and_counted_from(self):
        with tempfile.TemporaryDirectory() as folder:
            data, store = Path(folder), Store(Path(folder) / "tyr.db")
            game = {"started_at": "2026-12-01T10:00:00"}
            try:
                with mock.patch.object(coach, "facts", return_value=FACTS), mock.patch.object(coach.analytics, "all_games", return_value=[game] * 10):
                    self.assertIsNone(coach.latest(store.db, "1", data))
                    with self.assertRaises(ValueError):
                        coach.save(store.db, "1", data, [{**GOOD, "text": "You win 99%."}])
                    self.assertFalse((data / "coach").exists())
                    coach.save(store.db, "1", data, [GOOD])
                    coach.save(store.db, "1", data, [GOOD])
                    self.assertEqual(len(list((data / "coach").iterdir())), 2)
                with mock.patch.object(coach.analytics, "all_games", return_value=[game] * 13):
                    shown = coach.latest(store.db, "1", data)
                    self.assertEqual((shown["since"], shown["notes"][0]["facts"], "me" in shown), (3, [FACTS[1]["text"]], False))
                    self.assertIsNone(coach.latest(store.db, "2", data))   # somebody else is being tracked now
                (data / "coach" / "latest.json").write_text("{", encoding="utf-8")
                self.assertIsNone(coach.latest(store.db, "1", data))
            finally:
                store.close()


if __name__ == "__main__":
    unittest.main()
