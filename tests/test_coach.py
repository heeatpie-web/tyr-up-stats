"""Personal feedback: only facts, only cited numbers, never a name."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tyr_tracker import cache, coach, server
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

    def _match(self):
        players = [{"name": "Zed_the_1st", "me": True, "team": 0, "tank": "Helio", "damage": 900, "assist": 100, "blocked": 0, "damage_taken": 700, "kills": 1},
                   {"name": "Bravo", "me": False, "team": 0, "tank": "Atlas", "damage": 1500}, {"name": "Nasty", "me": False, "team": 1, "tank": "Fuse", "damage": 800}]
        return {"match_id": "0a1b2c3d-1111", "map": "Core", "started_at": "2026-12-01T10:00:00", "duration_s": 200.0, "winning_team": 1, "players": players,
                "deaths": [{"victim": "Bravo", "killer": "Nasty", "t": 65.0}, {"victim": "Zed_the_1st", "killer": "Nasty", "t": 90.0}],
                "review": {"me": {"alive": 90.0, "died": True, "killer": "Nasty", "killer_tank": "Fuse", "taken_by": [("Fuse", 700)], "travelled_m": 400, "ally_gap_m": 60, "ally_gap_at_death_m": 140, "first_hit": 50.0, "lasted_after_first_hit": 40.0},
                           "hits": [{"t": 80.0, "victim": "Zed_the_1st", "amount": 300, "source": "Nasty", "source_tank": "Fuse"}], "fights": [{"start": 100, "end": 130, "lost": 1, "killed": 0, "taken": 500, "dealt": 200, "square": "D4"}]},
                "breakdown": {"squares": [{"square": "D4", "seconds": 40, "dealt": 900, "taken": 700}]},
                "telemetry": {"cue_log": {"players": ["Zed_the_1st"], "tags": ["Module.Track.Destruct"], "ev": [[61.0, 0, 0]]}}}

    def test_one_match_is_told_without_a_name_a_date_or_an_id(self):
        compare = {"rows": [{"key": "ally_m", "label": "Middle distance to the nearest teammate", "unit": "m", "you": 60, "side": "above", "thin": False, "winners": {"n": 30, "mid": 36, "low": 25, "high": 45}, "losers": {"mid": 76}},
                            {"key": "ok", "label": "Fine", "unit": "m", "you": 30, "side": "inside", "winners": {"n": 30, "mid": 36, "low": 25, "high": 45}, "losers": {"mid": 76}}]}
        facts = coach.match_facts(self._match(), compare, [])
        text, by = " ".join(f["text"] + f["id"] for f in facts), {f["id"]: f["text"] for f in facts}
        for private in ("Zed", "Bravo", "Nasty", "2026", "0a1b2c3d"):
            self.assertNotIn(private, text)
        self.assertEqual(by["death"], "You were destroyed at 1:30 by Fuse, nearest teammate 140 m away")
        self.assertEqual(by["knocked"], "Your parts knocked out: track at 1:01")
        self.assertIn("you were already out", by["fight.1"])
        self.assertIn("lost", by["match"])
        self.assertIn("compare.ally_m", by)
        self.assertNotIn("compare.ok", by)
        self.assertEqual(len(by), len(facts))
        self.assertEqual(coach.match_facts({**self._match(), "players": []}, None, []), [])

    def test_a_match_note_must_be_about_the_match(self):
        known = [*FACTS, {"id": "usual.tank", "text": "All your Helio matches: middle damage 1650"}, {"id": "death", "text": "You were destroyed at 1:30"}]
        note = {**GOOD, "text": "You usually deal 1650.", "cites": ["usual.tank"]}
        self.assertTrue(any("happened in this match" in w for w in coach.check_match([note], known)))
        self.assertEqual(coach.check_match([{**note, "text": "Out at 1:30, before your usual 1650.", "cites": ["usual.tank", "death"]}], known), [])
        self.assertTrue(any("at most" in w for w in coach.check_match([{**GOOD}] * 5, known)))

    def test_match_notes_are_kept_apart_and_only_shown_to_you(self):
        with tempfile.TemporaryDirectory() as folder:
            data, store = Path(folder), Store(Path(folder) / "tyr.db")
            try:
                label = coach.label_of("m1")
                self.assertRegex(label, r"^match-[0-9a-f]{6}$")
                with self.assertRaises(ValueError):
                    coach.save_match(store.db, "1", data, label, FACTS, [{**GOOD, "text": "You win 99%."}])
                self.assertIsNone(coach.for_match("1", data, "m1"))
                self.assertEqual(server.answer(store, "/api/coach-match", {"id": ["m1"]}), {"notes": []})   # none is an answer, not an error
                before = cache.signature(store.db, data)
                coach.save_match(store.db, "1", data, label, FACTS, [GOOD])
                self.assertNotEqual(before, cache.signature(store.db, data))
                self.assertEqual(coach.for_match("1", data, "m1")["notes"][0]["facts"], [FACTS[1]["text"]])
                self.assertIsNone(coach.for_match("2", data, "m1"))
                self.assertIsNone(coach.latest(store.db, "1", data))
                games = [{"match_id": m, "label": coach.label_of(m)} for m in ("m2", "m1")]
                with mock.patch.object(coach, "played", return_value=games):
                    self.assertEqual([g["match_id"] for g in coach.waiting(store.db, "1", data)], ["m2"])
            finally:
                store.close()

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
