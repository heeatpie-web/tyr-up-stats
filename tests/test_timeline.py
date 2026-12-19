import tempfile
import unittest
from pathlib import Path

from tyr_tracker import detail
from tyr_tracker.store import Store


def match(duration=20.0, deaths=()):
    """Three fake tanks: Ann (recorder, team 1), Bo (team 1), Cy (team 0, seen only at times)."""
    return {
        "match_id": "m1", "duration_s": duration, "phase_start": 3.0, "deaths": list(deaths),
        "players": [
            {"name": "Ann", "team": 1, "track": [(t, 1000 * t, 0) for t in range(0, 21)], "health": [(0.5, 2000), (9.0, 1500)]},
            {"name": "Bo", "team": 1, "track": [(t, 1000 * t, 5000) for t in range(0, 21)], "health": [(0.5, 1800)]},
            # Seen 4-8 s, then a gap: no position, but health and totals still known.
            {"name": "Cy", "team": 0, "track": [(t, 0, 30000) for t in range(4, 9)], "health": [(1.0, 1200)]},
        ],
        "telemetry": {"timelines": {
            "Bo": {"spotted": [[6.0, 10.0]], "abilities": [7.5], "reloads": [5.0, 9.0]},
            "Cy": {"spotted": [], "abilities": [], "reloads": []}}},
    }


STATS = {"Ann": [(5.0, {"damage": 300, "damage_taken": 0}), (9.0, {"damage": 300, "damage_taken": 500})],
         "Cy": [(12.0, {"damage": 500, "damage_taken": 0})]}


class Samples(unittest.TestCase):
    def test_rows_start_at_the_match_and_use_whole_units(self):
        rows = detail.samples(match(), STATS)
        ann = rows["Ann"]
        self.assertEqual(ann[0][0], 4)  # first 2 s step after the countdown ended at 3 s
        self.assertEqual([r[0] for r in ann[:3]], [4, 6, 8])
        t, x, y, hp, dealt, taken, spotted, fired, ability, ally, energy, state = ann[1]
        self.assertEqual((t, x, y, hp, dealt, taken), (6, 600, 0, 2000, 300, 0))  # 6000 cm = 600 dm
        self.assertEqual(ann[3][3:6], (1500, 300, 500))
        self.assertTrue(all(isinstance(v, int) for r in ann for v in r if v is not None))

    def test_recorder_has_no_tags_and_teammates_do(self):
        rows = detail.samples(match(), STATS)
        self.assertEqual({r[6] for r in rows["Ann"]}, {None})
        bo = {r[0]: r for r in rows["Bo"]}
        self.assertEqual((bo[6][6], bo[8][6], bo[10][6]), (1, 1, 0))
        self.assertEqual((bo[6][7], bo[8][8], bo[10][7]), (1, 1, 1))  # reload at 5 s, ability at 7.5 s, reload at 9 s

    def test_ally_distance_and_gaps(self):
        rows = detail.samples(match(), STATS)
        self.assertEqual(rows["Ann"][0][9], 50)  # 5000 cm to Bo
        cy = {r[0]: r for r in rows["Cy"]}
        self.assertIsNotNone(cy[6][1])
        self.assertEqual((cy[14][1], cy[14][2], cy[14][9]), (None, None, None))
        self.assertIsNone(cy[6][9])  # no teammate with a position
        self.assertEqual((cy[10][4], cy[14][4]), (0, 500))
        self.assertIsNone(rows["Bo"][0][4])  # no running totals were sent for Bo

    def test_rows_stop_at_death(self):
        rows = detail.samples(match(deaths=[{"victim": "Bo", "t": 11.0}]), STATS)
        self.assertEqual(rows["Bo"][-1][0], 10)
        self.assertEqual(rows["Ann"][-1][0], 20)

    def test_last_row_before_death_has_the_killing_hit(self):
        stats = {**STATS, "Bo": [(5.0, {"damage": 0, "damage_taken": 100}), (11.8, {"damage": 0, "damage_taken": 1900})]}
        m = match(deaths=[{"victim": "Bo", "t": 11.0}])
        m["players"][1]["health"] = [(0.5, 1800), (11.9, 0)]
        last = detail.samples(m, stats)["Bo"][-1]
        self.assertEqual((last[0], last[3], last[5]), (10, 0, 1900))

    def test_no_duration_no_samples(self):
        self.assertEqual(detail.samples(match(duration=0), STATS), {})


class Saving(unittest.TestCase):
    def test_samples_are_saved_and_replaced_with_the_match(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        store = Store(Path(temp.name) / "t.db")
        self.addCleanup(store.close)
        m = match()
        saved = {**m, "started_at": "2026-12-01T10:00:00", "game_version": 1, "map": "Core", "mode": "Standard",
                 "winning_team": 1, "status": "complete", "warnings": [], "samples": detail.samples(m, STATS), "recorder": "Ann",
                 "players": [{**p, "steam_id": None, "clan": None, "party_id": None, "tank": "Slow", "main_talent": None,
                              "kills": 0, "damage": 0, "blocked": 0, "assist": 0, "damage_taken": 0} for p in m["players"]]}
        count = lambda table: store.db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
        for _ in range(2):
            store.save_match("s", "p", 1, saved)
            self.assertEqual(count("sample_keys"), 3)
            self.assertEqual(count("match_samples"), sum(len(v) for v in saved["samples"].values()))
        row = store.db.execute("SELECT s.* FROM match_samples s JOIN sample_keys k ON k.id = s.key WHERE k.name = 'Ann' AND s.t = 6").fetchone()
        self.assertEqual((row["x"], row["hp"], row["dealt"], row["spotted"], row["ally"]), (600, 2000, 300, None, 50))
        self.assertEqual(store.db.execute("SELECT json_extract(data, '$.recorder') FROM match_extra").fetchone()[0], "Ann")
        store.db.execute("DELETE FROM matches")
        self.assertEqual((count("sample_keys"), count("match_samples")), (0, 0))


if __name__ == "__main__":
    unittest.main()
