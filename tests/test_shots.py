"""Tests for 3D shell trajectories, exact per-shell blocks, mines/missiles, and holistic analytics."""
import json
import struct
import unittest
from unittest import mock
from types import SimpleNamespace

from tyr_tracker import armormodel, coaching, detail, narrative, shots, store


class FakeDecoder3D:
    @staticmethod
    def try_decode_rep_movement(payload, bits):
        # payload packs (loc_xyz_m, vel_cms, rot_pyr_deg) as 9 floats or (x,y,z) as 3 floats.
        vals = struct.unpack(f"<{len(payload) // 4}f", payload)
        out = {"loc": vals[:3]}
        if len(vals) >= 6:
            out["vel"] = vals[3:6]
        if len(vals) >= 9:
            out["rot"] = vals[6:9]
        return (out,)

    class BitReader:
        def __init__(self, payload, bits):
            self.payload, self.bits, self.pos = payload, bits, 0

        def int_packed(self):
            return struct.unpack("<I", self.payload[:4])[0]


def pack_mv(x, y, z, vx=0.0, vy=0.0, vz=0.0, pitch=0.0, yaw=0.0, roll=0.0):
    data = struct.pack("<9f", x, y, z, vx, vy, vz, pitch, yaw, roll)
    return len(data) * 8, data


class Flights(unittest.TestCase):
    def test_a_flight_is_kept_close_together_and_only_around_the_jet(self):
        tags = {1: "GameplayCue.CommanderAbilities.VTOL.Windup", 2: "GameplayCue.CommanderAbilities.VTOL.Complete"}
        cue = lambda t, n: (t, 0, 5, 0, 64, n)
        rows = [(k / 10, 1, 5, *pack_mv(k, -k, 300, pitch=350, yaw=-90, roll=181)) for k in range(400)]
        state = SimpleNamespace(event_rpcs={detail.CUE_RPCS[0]: [cue(10.0, 1), cue(20.0, 2)]}, raw_prop_samples={("BP_Vtol_C", "ReplicatedMovement"): rows})
        with mock.patch.object(detail, "_cue_tag", lambda dec, payload, bits, table: table[payload]):
            out = detail.collect_flights(FakeDecoder3D, state, tags, {}, {5: "Me"})["Me"]
        self.assertEqual((out[0][0], out[-1][0] <= 32.0, out[-1][0] >= 31.7), (9.5, True, True))
        self.assertLessEqual(max(b[0] - a[0] for a, b in zip(out, out[1:])), 0.31)
        self.assertEqual(out[0][1:], [95, -95, 300, 270.0, -10.0, -179.0])


class ShotExtraction3D(unittest.TestCase):
    def test_muzzle_start_uses_movement_not_downrange_open_loc_and_marks_exact_block(self):
        # open_loc sits 80 m downrange at the same t0=10.0 as the real movement start.
        rows = [
            (10.0, 0, 500, *pack_mv(0.0, 0.0, 10.0, 50000.0, 0.0, 5000.0, 5.7, 0.0)),
            (10.1, 0, 500, *pack_mv(50.0, 0.0, 14.0, 50000.0, 0.0, 3000.0, 3.4, 0.0)),
            (10.2, 0, 500, *pack_mv(100.0, 0.0, 16.0, 0.0, 0.0, 0.0, 2.0, 0.0)),
            (10.3, 0, 500, *pack_mv(100.0, 0.0, 16.0, 0.0, 0.0, 0.0, 2.0, 0.0)),
        ]
        state = SimpleNamespace(
            raw_prop_samples={("BP_Ammunition_Standard_C", "ReplicatedMovement"): rows},
            channel_opens=[{"time": 10.0, "actorGuid": 500, "archetypePath": "Default__BP_Ammunition_Standard_C",
                            "location": (8000.0, 0.0, 1500.0)}],
            channel_closes=[{"time": 10.5, "actorGuid": 500, "reason": "Dormancy"}],
            event_rpcs={"BroadcastBlockedMessage": [(10.22, 0, 500, 0, 0, b"")]},
        )
        found = detail.collect_shots(FakeDecoder3D, state, {}, {})
        self.assertEqual(len(found), 1)
        s = found[0]
        self.assertEqual((s["x0"], s["y0"], s["z0"]), (0, 0, 1000))
        self.assertEqual((s["x1"], s["y1"], s["z1"]), (10000, 0, 1600))
        self.assertEqual(s["z_mid"], 1400)
        self.assertEqual(s["z_max"], 1600)
        self.assertTrue(s["vel_stop"])
        self.assertTrue(s["blocked"])
        self.assertAlmostEqual(s["pitch0"], 5.7, places=1)
        self.assertGreater(s["speed0"], 500.0)

    def test_clip_stats_tracks_per_actor_capacity(self):
        f32 = lambda v: (32, struct.pack("<f", v))
        state = SimpleNamespace(raw_prop_samples={
            ("TyrAmmunitionComponent", "AuthoritativeClipSize"): [(0.0, 0, 10, *f32(3.0)), (0.0, 0, 11, *f32(1.0))],
            ("TyrAmmunitionComponent", "RemainingClipCapacity"): [
                (1.0, 0, 10, *f32(3.0)), (2.0, 0, 10, *f32(1.0)), (4.0, 0, 10, *f32(3.0)),  # early reload
                (5.0, 0, 10, *f32(0.0)), (7.0, 0, 10, *f32(3.0)),                          # empty reload
                (1.0, 0, 11, *f32(0.0)), (3.0, 0, 11, *f32(1.0)),                          # single-shot empty
            ],
        })
        cs = detail.collect_clip_stats(state)
        self.assertEqual(cs["empty_reloads"], 2)
        self.assertEqual(cs["early_reloads"], 1)


class HolisticShotAnalytics(unittest.TestCase):
    def _match(self):
        return {
            "match_id": "m1", "map": "Scorch", "duration_s": 240.0, "status": "complete",
            "winning_team": 0, "result": "win", "deaths": [],
            "players": [
                {"name": "Me", "me": True, "team": 0, "tank": "Helio", "damage": 2000, "kills": 2, "blocked": 400, "assist": 300,
                 "health": [[0, 2000], [100, 2000]], "track": [[t, 0, 0] for t in range(0, 61, 2)]},
                {"name": "Ally", "me": False, "team": 0, "tank": "Vanguard", "damage": 1500, "kills": 1, "blocked": 200, "assist": 100,
                 "health": [[0, 2000], [100, 2000]], "track": [[t, 4000, 0] for t in range(0, 61, 2)]},
                {"name": "Foe", "me": False, "team": 1, "tank": "Stealth", "damage": 1000, "kills": 0, "blocked": 300, "assist": 0,
                 "health": [[0, 1000], [100, 1000]], "track": [[t, 10000, 0] for t in range(0, 61, 2)]},
            ],
            "review": {"me": {"died": False, "ally_gap_m": 40}, "hits": [], "fights": []},
            "telemetry": {
                "orientations": {
                    "Me": [[t, 0, 0, 15.0, 0] for t in range(0, 61, 2)],
                    "Foe": [[t, 180, 180, 5.0, 0] for t in range(0, 61, 2)],
                },
                "timelines": {"Me": {"spotted": [[40, 60]]}},
                "shots": [
                    # Flies 25 m directly OVER Foe in 3D (x,y match Foe exactly, z is 30 m vs 5 m): must be MISS!
                    {"t": 10.0, "end": 10.2, "x0": 0, "y0": 0, "z0": 1500, "x1": 10000, "y1": 0, "z1": 3000,
                     "ammo": "Standard", "by": "Me", "exact": True, "speed0": 800.0, "pitch0": 8.0},
                    # Exact actor-matched blocked shot right on Foe's front armor.
                    {"t": 45.0, "end": 45.2, "x0": 0, "y0": 0, "z0": 1500, "x1": 10000, "y1": 0, "z1": 500,
                     "ammo": "HighExplosive", "by": "Me", "exact": True, "blocked": True, "speed0": 700.0, "pitch0": -5.0},
                ],
                "mines": [{"t": 20.0, "end": 40.0, "x": 2000, "y": 500, "z": 500, "owner": "Ally", "team": 0}],
                "missiles": [{"t": 30.0, "end": 31.0, "x0": 0, "y0": 0, "z0": 1500, "x1": 10000, "y1": 0, "z1": 500, "owner": "Me", "team": 0, "ks27": True}],
                "clip_stats": {"clip_size": 3, "empty_reloads": 5, "early_reloads": 1},
            },
        }

    def test_3d_over_miss_is_not_counted_as_flat_2d_deflect(self):
        classified = shots.classify_match(self._match())
        self.assertEqual(classified[0]["outcome"], "miss")
        self.assertTrue(classified[0]["used_3d"])
        self.assertEqual(classified[0]["miss_vert_m"], 25.0)
        self.assertEqual(classified[1]["outcome"], "deflect")
        self.assertTrue(classified[1]["blocked_exact"])
        self.assertEqual(classified[1]["zone"], "Front")
        self.assertEqual(classified[1]["part"], "lower")
        self.assertEqual(classified[1]["panel"], "Tracks / lower hull")
        self.assertTrue(classified[1]["spotted_firing"])
        self.assertTrue(classified[1]["ally_near"])

    def _one(self, x1, z1=600, blocked=False, blocked_events=(), hits=(), health=None, y1=0):
        m = self._match()
        m["telemetry"]["shots"] = [{"t": 45.0, "end": 45.2, "x0": 0, "y0": 0, "z0": 1500, "x1": x1, "y1": y1, "z1": z1,
                                    "ammo": "Standard", "by": "Me", "exact": True, "blocked": blocked}]
        m["telemetry"]["blocked_events"], m["review"]["hits"] = list(blocked_events), list(hits)
        if health:
            m["players"][2]["health"] = health
        return shots.classify_match(m)[0]

    def test_a_shell_that_stops_beside_a_tank_is_a_miss_not_a_bounce(self):
        if "Stealth" not in armormodel.silhouettes():
            self.skipTest("the models are Git LFS pointers here")
        front = 10000 - 100 * armormodel.silhouettes()["Stealth"]["L1"]   # Foe faces the shooter
        self.assertEqual(self._one(front - 150)["outcome"], "miss")
        self.assertEqual(self._one(front - 50)["outcome"], "deflect")
        self.assertEqual(self._one(front - 150, blocked_events=[45.2])["outcome"], "miss", "somebody else's bounce at the same moment")
        self.assertEqual(self._one(front - 150, blocked=True)["outcome"], "deflect", "the game said this shell was blocked")

    def test_a_blocked_shell_does_not_take_the_credit_for_another_ones_damage(self):
        hit = {"victim": "Foe", "t": 45.2, "amount": 300, "source": "Me"}
        shot = self._one(9800, blocked=True, hits=[hit], health=[[0, 1000], [45.2, 700]])
        self.assertEqual((shot["outcome"], shot["damage"]), ("deflect", 0))

    def test_the_turret_starts_at_each_tanks_own_hull_top(self):
        if "Slow" not in armormodel.silhouettes():
            self.skipTest("the models are Git LFS pointers here")
        self.assertEqual(shots.turret_cut("Slow"), shots.turret_cut("Helio"))
        self.assertAlmostEqual(shots.turret_cut("Helio"), 2.02, places=2)   # its hull is 1.87 m high; other heavies are taller
        self.assertEqual(shots.classify_panel(2.2, "Heavy", 0, 0, 0, 0, 0, 1000, cut=shots.turret_cut("Helio"))[0], "turret")
        self.assertEqual(shots.turret_cut(None), 2.1)

    def test_classify_panel_separates_turret_hull_and_tracks_with_turret_yaw(self):
        # Tank facing east (hull=0), turret turned south (turret=90). Shooter is due south (0, 1000).
        part, panel, zone, _, _, exact, used_tur = shots.classify_panel(2.8, "Medium", 0, 90, 0, 0, 0, 1000)
        self.assertEqual((part, panel, zone, exact, used_tur), ("turret", "Turret front", "Front", False, True))

        part, panel, zone, _, _, exact, used_tur = shots.classify_panel(1.5, "Medium", 0, 90, 0, 0, 0, 1000)
        self.assertEqual((part, panel, zone, exact, used_tur), ("hull", "Hull right side", "Right side", False, False))

        part, panel, _, _, _, exact, _ = shots.classify_panel(0.4, "Medium", 0, 90, 0, 0, 0, 1000)
        self.assertEqual((part, panel, exact), ("lower", "Tracks / lower hull", False))

        # No 3D height -> never guesses turret vs hull.
        part, panel, zone, _, _, exact, used_tur = shots.classify_panel(None, "Medium", 0, 90, 0, 0, 0, 1000)
        self.assertEqual((part, panel, zone, exact, used_tur), (None, "Right side", "Right side", False, False))

        # Exact module-destruct cue overrides height estimate.
        part, panel, _, _, _, exact, _ = shots.classify_panel(1.5, "Medium", 0, 90, 0, 0, 0, 1000, module_cue="Module.Turret.Destruct")
        self.assertEqual((part, panel, exact), ("turret", "Turret front", True))

    def test_summarize_match_and_narrative_integration(self):
        m = self._match()
        sa = shots.summarize_match(m)
        m["shot_analysis"] = sa
        self.assertEqual(sa["total"], 2)
        self.assertEqual(sa["has_3d"], 2)
        self.assertEqual(sa["exact_blocked"], 1)
        self.assertEqual(sa["mines"]["count"], 1)
        self.assertEqual(sa["missiles"]["ks27"], 1)
        self.assertTrue(any("clip" in t.lower() for t in sa["insights"]))
        rep = narrative.build(m)
        blob = " ".join(p for s in rep["sections"] for p in (s.get("paragraphs") or []))
        self.assertIn("2 tracked shells (2 with 3D trajectory)", blob)
        self.assertIn("1 Sentinel mines", blob)

    def test_cross_summary_aggregates_db(self):
        s = store.Store(":memory:")
        self.addCleanup(s.db.close)
        m = self._match()
        with s.db:
            s.db.execute("INSERT INTO replays (sha256, archive_path, match_id, extractor_version) VALUES ('s1','s1.replay','m1',13)")
            s.db.execute("INSERT INTO matches (match_id, replay_sha256, started_at, duration_s, map, status, winning_team, warnings) VALUES ('m1','s1','2026-12-19T12:00:00',240,'Scorch','complete',0,'[]')")
            for p in m["players"]:
                sid = "me1" if p["me"] else p["name"]
                s.db.execute("INSERT INTO match_players (match_id, steam_id, name, team, tank) VALUES (?,?,?,?,?)", ("m1", sid, p["name"], p["team"], p["tank"]))
                s.db.execute("INSERT INTO timelines VALUES (?,?,?,?)", ("m1", p["name"], json.dumps(p["health"]), json.dumps(p["track"])))
            s.db.execute("INSERT INTO match_extra VALUES (?,?)", ("m1", json.dumps({"telemetry": m["telemetry"]})))
        cs = shots.cross_summary(s.db, "me1")
        self.assertEqual((cs["matches"], cs["matches_3d"], cs["exact_blocked"], cs["mines"], cs["missiles"]), (1, 1, 1, 1, 1))


if __name__ == "__main__":
    unittest.main()
