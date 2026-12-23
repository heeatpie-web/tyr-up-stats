"""Map elevation (cache, interpolation, outliers) and the composition meta enrichment."""
import json
import tempfile
import unittest
from pathlib import Path

from tyr_tracker import analytics, store


def _add_match(s, mid, map_name="Scorch", players=(), orient=None, tracks=None, status="complete"):
    s.db.execute("INSERT INTO replays (sha256, archive_path, extractor_version) VALUES (?, ?, 12)", (mid, mid + ".replay"))
    s.db.execute("INSERT INTO matches (match_id, replay_sha256, started_at, duration_s, map, status, winning_team, warnings)"
                 " VALUES (?, ?, '2026-12-18T12:00:00', 180, ?, ?, 0, '[]')", (mid, mid, map_name, status))
    for name, tank in players:
        s.db.execute("INSERT INTO match_players (match_id, steam_id, name, team, tank) VALUES (?,?,?,?,?)", (mid, "id-" + name, name, 0, tank))
    for name, trk in (tracks or {}).items():
        s.db.execute("INSERT INTO timelines (match_id, name, health, track) VALUES (?,?,?,?)", (mid, name, "[]", json.dumps(trk)))
    s.db.execute("INSERT INTO match_extra VALUES (?,?)", (mid, json.dumps({"telemetry": {"orientations": orient or {}}})))


def _set_extra(s, mid, orient):
    s.db.execute("DELETE FROM match_extra WHERE match_id = ?", (mid,))
    s.db.execute("INSERT INTO match_extra VALUES (?,?)", (mid, json.dumps({"telemetry": {"orientations": orient}})))


class ElevationTests(unittest.TestCase):
    def setUp(self):
        analytics._ELEV_CACHE.clear()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.s = store.Store(Path(self.tmp.name) / "tyr.db")
        self.addCleanup(self.s.db.close)

    def _pts(self, map_name="Scorch"):
        return {(p[0], p[1]): p[2] for p in analytics.map_elevation(self.s.db, map_name).get("points", ())}

    def test_interpolates_position_between_track_samples(self):
        _add_match(self.s, "m1", players=[("Ann", "Slow")], tracks={"Ann": [[0, 0, 0], [2, 1000, 0]]},
                   orient={"Ann": [[1.0, 0, 0, 5.0, 0]]})
        self.assertEqual(self._pts(), {(500, 0): 5.0})  # halfway along the segment

    def test_no_position_across_a_track_gap_and_samples_without_z_skipped(self):
        _add_match(self.s, "m1", players=[("Ann", "Slow")], tracks={"Ann": [[0, 0, 0], [10, 1000, 0]]},
                   orient={"Ann": [[5.0, 0, 0, 5.0, 0], [0.5, 0, 0, None, 0]]})
        self.assertEqual(analytics.map_elevation(self.s.db, "Scorch"), {})

    def test_each_square_says_how_many_tanks_were_on_it(self):
        still = [[0, 0, 0], [2, 0, 0]]
        _add_match(self.s, "m1", players=[("Ann", "Slow"), ("Bob", "Slow")], tracks={"Ann": still, "Bob": still},
                   orient={"Ann": [[0.5, 0, 0, 5.0, 0], [1.0, 0, 0, 5.0, 0]], "Bob": [[1.0, 0, 0, 5.0, 0]]})
        _add_match(self.s, "m2", players=[("Ann", "Slow")], tracks={"Ann": still}, orient={"Ann": [[1.0, 0, 0, 5.0, 0]]})
        self.assertEqual(analytics.map_elevation(self.s.db, "Scorch")["points"], [[0, 0, 5.0, 3]])

    def test_ikarus_is_skipped(self):
        _add_match(self.s, "m1", players=[("Jet", "Vtol")], tracks={"Jet": [[0, 0, 0], [2, 0, 0]]},
                   orient={"Jet": [[1.0, 0, 0, 90.0, 0]]})
        self.assertEqual(analytics.map_elevation(self.s.db, "Scorch"), {})

    def test_airborne_samples_stripped_per_cell(self):
        zs = [10.0, 10.0, 10.0, 10.0, 30.0]
        _add_match(self.s, "m1", players=[("Ann", "Slow")], tracks={"Ann": [[0, 0, 0], [3, 0, 0]]},
                   orient={"Ann": [[i * 0.5, 0, 0, z, 0] for i, z in enumerate(zs)]})
        self.assertEqual(self._pts(), {(0, 0): 10.0})

    def test_lone_sample_far_from_its_neighbours_is_dropped(self):
        track, ori = [], []
        for i, (gx, gy) in enumerate((gx, gy) for gx in (-500, 0, 500) for gy in (-500, 0, 500)):
            track += [[i * 10, gx, gy], [i * 10 + 1, gx, gy]]
            n = 1 if (gx, gy) == (0, 0) else 3
            ori += [[i * 10 + 0.1 * k, 0, 0, 40.0 if (gx, gy) == (0, 0) else 10.0, 0] for k in range(n)]
        _add_match(self.s, "m1", players=[("Ann", "Slow")], tracks={"Ann": track}, orient={"Ann": ori})
        pts = self._pts()
        self.assertNotIn((0, 0), pts)
        self.assertEqual(len(pts), 8)

    def test_percentile_clip_range(self):
        # one sample per cell with the cell number as height, so p3 / p97 are easy to predict
        track = [[i, i * 500, 0] for i in range(100)]
        ori = {"Ann": [[float(i), 0, 0, float(i), 0] for i in range(100)]}
        _add_match(self.s, "m1", players=[("Ann", "Slow")], tracks={"Ann": track}, orient=ori)
        res = analytics.map_elevation(self.s.db, "Scorch")
        self.assertEqual((res["z_min"], res["z_max"]), (3.0, 97.0))

    def test_cache_refreshes_when_a_match_is_reprocessed_without_count_change(self):
        trk = {"Ann": [[0, 0, 0], [3, 0, 0]]}
        _add_match(self.s, "m1", players=[("Ann", "Slow")], tracks=trk, orient={"Ann": [[1.0, 0, 0, 10.0, 0]]})
        self.assertEqual(self._pts(), {(0, 0): 10.0})
        with self.s.db:  # same count, same newest match id, new data
            _set_extra(self.s, "m1", {"Ann": [[1.0, 0, 0, 120.5, 0]]})
        self.assertEqual(self._pts(), {(0, 0): 120.5})

    def test_cache_refreshes_when_extractor_version_changes(self):
        trk = {"Ann": [[0, 0, 0], [3, 0, 0]]}
        _add_match(self.s, "m1", players=[("Ann", "Slow")], tracks=trk, orient={"Ann": [[1.0, 0, 0, 10.0, 0]]})
        first = analytics.map_elevation(self.s.db, "Scorch")
        self.assertIs(analytics.map_elevation(self.s.db, "Scorch"), first)  # unchanged: served from cache
        with self.s.db:
            self.s.db.execute("UPDATE replays SET extractor_version = 13")
        self.assertIsNot(analytics.map_elevation(self.s.db, "Scorch"), first)

    def test_other_map_and_blank_map(self):
        _add_match(self.s, "m1", players=[("Ann", "Slow")], tracks={"Ann": [[0, 0, 0], [3, 0, 0]]}, orient={"Ann": [[1.0, 0, 0, 10.0, 0]]})
        self.assertEqual(analytics.map_elevation(self.s.db, "Core"), {})
        self.assertEqual(analytics.map_elevation(self.s.db, ""), {})


def _team_match(s, mid, winner, t0, t1, status="complete", damage=1000):
    s.db.execute("INSERT INTO replays (sha256, archive_path, imported_at) VALUES (?, ?, '2026-12-18T12:00:00')", (mid, mid))
    s.db.execute("INSERT INTO matches (match_id, replay_sha256, started_at, duration_s, map, status, winning_team, warnings)"
                 " VALUES (?, ?, '2026-12-18T12:00:00', 180, 'Scorch', ?, ?, '[]')", (mid, mid, status, winner))
    rows = [(mid, f"{mid}-{team}-{i}", f"P{team}{i}", team, tank, damage) for team, tanks in ((0, t0), (1, t1)) for i, tank in enumerate(tanks)]
    s.db.executemany("INSERT INTO match_players (match_id, steam_id, name, team, tank, damage) VALUES (?,?,?,?,?,?)", rows)


HEAVY, LIGHT = "Slow", "Blink"


class CompositionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.s = store.Store(self.dir / "tyr.db")
        self.addCleanup(self.s.db.close)

    def _community(self, text):
        (self.dir / "community").mkdir(exist_ok=True)
        (self.dir / "community" / "tyrstats.json").write_text(text, encoding="utf-8")
        return analytics.compositions(self.s.db, None)["community"]

    def test_missing_corrupt_and_old_schema_community_file_degrade_quietly(self):
        self.assertIsNone(analytics.compositions(self.s.db, None)["community"])  # no file
        for text in ("{not json", "", "[]", "7", "null", '{"overall": "x"}', '{"overall": []}', '{"overall": [1, null, "a"]}',
                     '{"overall": [{"tank": "Slow"}]}',  # old schema: no games or win rate
                     '{"overall": [{"tank": "Slow", "games": "many", "win_rate": "high"}]}',
                     '{"overall": 5}'):
            self.assertIsNone(self._community(text), text)

    def test_bad_by_map_is_ignored_but_overall_still_used(self):
        rows = [{"tank": "Slow", "games": 100, "win_rate": 0.55, "avg_damage": 1500, "avg_blocked": 500, "avg_assist": 500, "avg_kills": 1.0}]
        for by_map in ([1, 2], "x", {"Scorch": 5}, {"Scorch": [None, 3]}, None):
            got = self._community(json.dumps({"overall": rows, "by_map": by_map}))
            self.assertEqual(got["classes"][2]["class"], "Heavy", by_map)
            self.assertEqual(got["by_map"], [])

    def test_valid_community_file_and_setting_off(self):
        rows = [{"tank": "Slow", "games": 100, "win_rate": 0.6, "avg_damage": 1500}, {"tank": "Blink", "games": 100, "win_rate": 0.4, "avg_damage": 1000}]
        got = self._community(json.dumps({"overall": rows}))
        cls = {c["class"]: c for c in got["classes"]}
        self.assertEqual((cls["Heavy"]["win_rate"], cls["Light"]["win_rate"], cls["Medium"]["win_rate"]), (0.6, 0.4, None))
        self.assertEqual(cls["Heavy"]["pick_share"], 0.5)
        self.assertIsNone(analytics.compositions(self.s.db, None, community=False)["community"])

    def test_win_rate_above_one_is_clamped_not_trusted(self):
        rows = [{"tank": "Slow", "games": 100, "win_rate": 55.0, "avg_damage": 1500}]
        self.assertEqual(self._community(json.dumps({"overall": rows}))["classes"][2]["win_rate"], 0.0)

    def test_lobby_rates_are_mirror_symmetric(self):
        _team_match(self.s, "a", 0, [HEAVY, HEAVY], [LIGHT, LIGHT])
        _team_match(self.s, "b", 1, [LIGHT, LIGHT], [HEAVY, LIGHT])
        _team_match(self.s, "c", 1, [HEAVY, LIGHT], [HEAVY, LIGHT])  # equal mix: counts for neither side
        got = analytics.compositions(self.s.db, None)
        heavy = next(x for x in got["by_class_edge"] if x["class"] == "Heavy")
        light = next(x for x in got["by_class_edge"] if x["class"] == "Light")
        self.assertEqual((heavy["wins"], heavy["games"]), (2, 2))
        self.assertEqual((light["wins"], light["games"]), (0, 2))
        # Every decided match adds one winning and one losing team to each count table.
        for cls in ("Light", "Medium", "Heavy"):
            self.assertEqual(sum(r["games"] for r in got["by_count"][cls]), 2 * got["matches"])
            self.assertEqual(sum(r["wins"] for r in got["by_count"][cls]), got["matches"])
        self.assertEqual((heavy["avg_win"], heavy["avg_loss"]), (1.33, 0.33))

    def test_unknown_result_is_a_range_for_you_and_not_in_lobby_totals(self):
        _team_match(self.s, "a", 0, [HEAVY, HEAVY], [LIGHT, LIGHT])
        _team_match(self.s, "u", None, [HEAVY, HEAVY], [LIGHT, LIGHT])
        self.s.db.execute("UPDATE match_players SET steam_id = 'me' WHERE name = 'P00'")
        got = analytics.compositions(self.s.db, "me")
        self.assertEqual(got["matches"], 1)
        more = got["yours"]["Heavy"]["more"]
        self.assertEqual((more["games"], more["wins"], more["unknown"], more["rate"]), (2, 1, 1, None))
        self.assertEqual((more["low"], more["high"]), (0.5, 1.0))

    def test_class_output_ignores_replays_that_stopped_early(self):
        _team_match(self.s, "a", 0, [HEAVY], [LIGHT], damage=2000)
        _team_match(self.s, "b", None, [HEAVY], [LIGHT], status="no_scoreboard", damage=100)
        got = {x["class"]: x for x in analytics.compositions(self.s.db, None)["by_class_stats"]}
        self.assertEqual((got["Heavy"]["tank_games"], got["Heavy"]["avg_damage"]), (1, 2000))


if __name__ == "__main__":
    unittest.main()
