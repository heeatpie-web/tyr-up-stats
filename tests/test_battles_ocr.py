import json
import sqlite3
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

from tyr_tracker import battles_ocr
from tyr_tracker.store import Store

PAGE = json.loads((Path(__file__).parent / "fixtures" / "battles" / "page_988.json").read_text())
ME = "76561190000000001"


class ParseTest(unittest.TestCase):
    def test_reads_rows_from_a_real_capture(self):
        rows = battles_ocr.parse(PAGE, 988)
        self.assertEqual([r["result"] for r in rows], ["loss", "loss", "win", "loss", "loss"])
        self.assertTrue(all(r["tank"] == "Slow" for r in rows))
        self.assertEqual([r["damage"] for r in rows], [792, 1564, 1629, 1978, 869])
        self.assertEqual([r["xp"] for r in rows], [1201, 2712, 2417, 2441, 956])
        # The unclaimed row draws its stats one column left.
        self.assertEqual((rows[0]["assist"], rows[0]["blocked"]), (300, 184))
        self.assertEqual((rows[3]["assist"], rows[3]["blocked"]), (241, 1173))

    def test_reads_paddleocr_output_with_dates_and_maps(self):
        page = json.loads((Path(__file__).parent / "fixtures" / "battles" / "page_988_paddle.json").read_text())
        rows = battles_ocr.parse(page, 988)
        self.assertEqual([r["result"] for r in rows], ["loss", "loss", "win", "loss", "loss"])
        self.assertEqual([r["map"] for r in rows], ["Fields", "Divide", "Scorch", "Expanse", "Expanse"])
        self.assertEqual([r["damage"] for r in rows], [792, 1564, 1629, 1978, 869])
        self.assertEqual(rows[0]["ended_at"], "2026-12-17T17:30:00")  # read as "12/37/26, S:3B PM"
        self.assertEqual(rows[1]["ended_at"], "2026-12-17T17:14:00")  # map and date split into two lines
        self.assertEqual((rows[1]["kills"], rows[2]["kills"]), (1, 1))

    def test_small_pieces(self):
        self.assertEqual(battles_ocr._result("VICTORV"), "win")
        self.assertEqual(battles_ocr._result("DEFEAT"), "loss")
        self.assertIsNone(battles_ocr._result("CASUAL"))
        self.assertEqual(battles_ocr._tank("HELIO"), "Slow")
        self.assertEqual(battles_ocr._tank("HEL1O"), None)  # digits are dropped, so too short to trust
        self.assertEqual(battles_ocr._tank("MAUI"), "Ram")
        self.assertEqual(battles_ocr._number("1.173"), 1173)
        self.assertEqual(battles_ocr._number("–"), 0)
        self.assertIsNone(battles_ocr._number("o:vt9E"))
        when, where = battles_ocr._date("FIELDS · 12/17/26, 5:30 PM")
        self.assertEqual((when, where), (datetime(2026, 12, 17, 17, 30), "Fields"))


class AlignTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.store = Store(str(Path(self.dir.name) / "tyr.db"))
        db = self.store.db
        db.execute("PRAGMA foreign_keys = OFF")  # no replay files in this test
        # Newest first on the page: Fields (left early, unknown), Divide, Scorch, Expanse, Expanse.
        logged = [("m5", "2026-12-17T17:27:00", "Fields", None, None),
                  ("m4", "2026-12-17T17:09:00", "Divide", "loss", 1564),
                  ("m3", "2026-12-17T17:01:00", "Scorch", "win", 1629),
                  ("m2", "2026-12-17T16:53:00", "Expanse", "loss", 1978),
                  ("m1", "2026-12-17T16:47:00", "Expanse", None, None),
                  ("m0", "2026-12-17T16:30:00", "Core", "win", None)]
        for match_id, started, map_name, result, damage in logged:
            db.execute("INSERT INTO log_matches VALUES (?,?,?,?,?,?,?)", (match_id, started, 200.0, map_name, "Slow", result, ME))
            if damage is not None:
                db.execute("INSERT INTO matches (match_id, replay_sha256, started_at, duration_s, map, mode, winning_team, status, warnings)"
                           " VALUES (?,?,?,?,?,?,?,?,'[]')", (match_id, match_id, started, 200.0, map_name, "Standard",
                                                         0 if result == "win" else 1, "complete"))
                db.execute("INSERT INTO match_players (match_id, name, steam_id, team, tank, damage) VALUES (?,?,?,?,?,?)",
                           (match_id, "me", ME, 0, "Slow", damage))
        db.commit()

    def tearDown(self):
        self.store.close()
        self.dir.cleanup()

    def test_scoreboard_result_ties_to_the_named_match(self):
        uid = "b64398d0-a45a-4570-b71a-095802a0aeda"
        self.store.db.execute("INSERT INTO log_matches VALUES (?,?,?,?,?,?,?)", (uid, "2026-12-18T22:23:00", 200.0, "Core", "Slow", None, ME))
        self.store.db.commit()
        box = {"x": 10.0, "y": 10.0, "w": 50.0, "h": 20.0}
        keep = Path(self.dir.name) / "ocr"
        self.assertEqual(battles_ocr.save_scoreboard(self.store, ME, uid, [{"text": "VICTORY", **box}, {"text": "Alice", **box}], keep), "win")
        self.assertEqual(self.store.db.execute("SELECT result FROM battles WHERE match_id=?", (uid,)).fetchone()[0], "win")
        self.assertTrue((keep / f"{uid}.json").exists())
        # Mixed words, an unknown match, or a bad id: nothing saved.
        self.assertIsNone(battles_ocr.scoreboard_result([{"text": "VICTORY", **box}, {"text": "DEFEAT", **box}]))
        self.assertIsNone(battles_ocr.save_scoreboard(self.store, ME, "00000000-0000-0000-0000-000000000000", [{"text": "DEFEAT", **box}]))
        self.assertIsNone(battles_ocr.save_scoreboard(self.store, ME, "../x", [{"text": "DEFEAT", **box}]))

    def test_saves_the_unknown_results(self):
        saved = battles_ocr.save(self.store, ME, battles_ocr.parse(PAGE, 988), at=datetime(2026, 12, 17, 21, 51))
        self.assertEqual(saved, 5)
        got = dict(self.store.db.execute("SELECT match_id, result FROM battles").fetchall())
        self.assertEqual(got["m5"], "loss")
        self.assertEqual(got["m1"], "loss")
        self.assertNotIn("m0", got)

    def test_refuses_when_a_known_result_disagrees(self):
        rows = battles_ocr.parse(PAGE, 988)
        rows[2]["result"] = "loss"  # the Scorch match is a known win
        self.assertEqual(battles_ocr.save(self.store, ME, rows, at=datetime(2026, 12, 17, 21, 51)), 0)

    def test_refuses_without_an_anchor(self):
        rows = [dict(r, damage=None) for r in battles_ocr.parse(PAGE, 988)]
        self.assertEqual(battles_ocr.save(self.store, ME, rows), 0)


if __name__ == "__main__":
    unittest.main()
