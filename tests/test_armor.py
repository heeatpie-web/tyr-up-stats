"""Tests for the Armor page data: impact zones per tank and point of view."""
import json
import math
import struct
import unittest
from datetime import datetime, timezone

from tyr_tracker import gamedata, armormodel, shots, store


def _shot(outcome, target_tank, part, zone, *, me_target=False, me_fired=False, by_tank="Maul", ammo="Standard",
          angle="straight", rng="close", exact_panel=False, blocked=False, panel=None):
    return {"outcome": outcome, "target_tank": target_tank, "part": part, "zone": zone, "me_target": me_target,
            "me_fired": me_fired, "by_tank": by_tank, "ammo": ammo, "angle_band": angle, "range_band": rng,
            "exact_panel": exact_panel, "blocked_exact": blocked,
            "panel": panel if panel is not None else (f"{part} {zone}" if part else zone), "plate_angle": 10, "dist_m": 50.0,
            "speed0": None, "pitch0": None}


class Deployed(unittest.TestCase):
    def test_the_jet_starts_as_the_tank_and_ends_as_a_plane(self):
        tank, jet = armormodel.model("Vtol"), armormodel.deployed("Ikarus")
        if not tank or not jet:
            self.skipTest("the models are Git LFS pointers here")
        first, last = jet["frames"][0], jet["frames"][-1]
        self.assertEqual({len(f) for f in jet["frames"]}, {len(tank["pos"])})   # the same corners, so the same plates
        self.assertLess(max(abs(a - b) for a, b in zip(first, tank["pos"])), 50)
        wide = lambda f: max(f[2::3]) - min(f[2::3])
        self.assertGreater(wide(last), wide(first) * 2)   # the wings are out
        self.assertLess(jet["guns"][-1][3], jet["guns"][0][3] / 2)   # and the gun is drawn in

    def test_the_arbalest_puts_out_its_legs_and_keeps_its_gun(self):
        tank, siege = armormodel.model("CanOpener"), armormodel.deployed("CanOpener")
        if not tank or not siege:
            self.skipTest("the models are Git LFS pointers here")
        first, last = siege["frames"][0], siege["frames"][-1]
        wide = lambda f: max(f[2::3]) - min(f[2::3])
        self.assertGreater(wide(last), wide(first) + 200)
        self.assertLess(min(last[1::3]), min(first[1::3]))   # the feet reach lower than the hull
        self.assertEqual(len(siege["guns"]), len(siege["frames"]))
        self.assertAlmostEqual(siege["guns"][-1][3], tank["gun"]["length"], delta=5)
        self.assertIsNone(armormodel.deployed("Helio"))

    def test_the_shape_from_above_holds_the_whole_tank(self):
        """Every plate lies inside the drawn outline: traced from the middle, long tanks were pinched in like an hourglass."""
        def inside(poly, x, z, slack=0.15):
            hit = False
            for (x1, z1), (x2, z2) in zip(poly, poly[1:] + poly[:1]):
                length = (x2 - x1) ** 2 + (z2 - z1) ** 2
                u = max(0, min(1, ((x - x1) * (x2 - x1) + (z - z1) * (z2 - z1)) / length)) if length else 0
                if math.hypot(x - x1 - u * (x2 - x1), z - z1 - u * (z2 - z1)) <= slack:
                    return True
                if (z1 > z) != (z2 > z) and x < (x2 - x1) * (z - z1) / (z2 - z1) + x1:
                    hit = not hit
            return hit
        for code, sil in armormodel.silhouettes().items():
            m = armormodel.model(code)
            corners = {(m["pos"][v * 3] / 100, m["pos"][v * 3 + 2] / 100) for t, p in enumerate(m["part"]) if p == 0 for v in m["tri"][t * 3:t * 3 + 3]}
            out = [c for c in corners if not inside(sil["hull"], *c)]
            self.assertLess(len(out), 0.03 * len(corners) + 1, code)
            self.assertLess(len(sil["hull"]), 60, code)

    def test_the_parts_that_can_be_knocked_out_are_marked(self):
        for code in gamedata.catalog()["tanks"]:
            m = armormodel.model(code)
            if not m:
                continue
            self.assertEqual(len(m["spot"]), len(m["thick"]), code)
            self.assertTrue(any(m["spot"]), code)
            self.assertLessEqual(max(m["spot"]), len(armormodel.SPOTS), code)

    def test_every_tank_has_its_barrel(self):
        if not armormodel.model("Slow"):
            self.skipTest("the models are Git LFS pointers here")
        for code in armormodel.gamedata.catalog()["tanks"]:
            m = armormodel.model(code)
            if m:
                self.assertIsNotNone(m["gun"], code)
                self.assertGreater(m["gun"]["length"], 100, code)
                self.assertGreaterEqual(m["gun"]["at"][0], m["pivot"][0], code)   # in front of what it turns about


class ArmorEntryTests(unittest.TestCase):
    def test_cells_count_hits_and_bounces_and_skip_misses_and_unplaced(self):
        rows = [
            _shot("hit", "Helio", "hull", "Front"), _shot("hit", "Helio", "hull", "Front"),
            _shot("deflect", "Helio", "hull", "Front", blocked=True, angle="steep"),
            _shot("hit", "Helio", "turret", "Rear", exact_panel=True, by_tank="Pyre", ammo="Siege"),
            _shot("deflect", "Helio", None, None),   # no height reading: counted, not placed
            _shot("miss", "Helio", None, None),
        ]
        e = shots._armor_entry(rows, "taken")
        self.assertEqual((e["n"], e["hits"], e["bounces"], e["unplaced"]), (5, 3, 2, 1))
        cells = {(c["part"], c["zone"]): c for c in e["cells"]}
        self.assertEqual((cells[("hull", "Front")]["hits"], cells[("hull", "Front")]["bounces"]), (2, 1))
        self.assertEqual(cells[("turret", "Rear")]["exact"], 1)
        self.assertEqual((e["exact_bounces"], e["exact_panels"]), (1, 1))
        steep = next(b for b in e["by_angle"] if b["key"] == "steep")
        self.assertEqual((steep["hits"], steep["bounces"], steep["n"]), (0, 1, 1))
        top = e["pen_top"][0]
        self.assertEqual((top["panel"], top["tank"], top["hits"]), ("hull Front", "Maul", 2))

    def test_fired_view_does_not_name_a_shooter_tank(self):
        e = shots._armor_entry([_shot("hit", "Maul", "hull", "Rear", me_fired=True)], "fired")
        self.assertIsNone(e["pen_top"][0]["tank"])


class ArmorRouteTests(unittest.TestCase):
    def test_summary_groups_by_point_of_view_and_route_serves_it(self):
        s = store.Store(":memory:")
        self.addCleanup(s.db.close)
        track = [[float(t), 0.0, 0.0] for t in range(0, 30)]
        foe_track = [[float(t), 3000.0, 0.0] for t in range(0, 30)]
        with s.db:
            s.db.execute("INSERT INTO replays (sha256, archive_path, match_id, extractor_version) VALUES ('s1','s1.replay','m1',13)")
            s.db.execute("INSERT INTO matches (match_id, replay_sha256, started_at, duration_s, map, status, winning_team, warnings) VALUES ('m1','s1','2026-12-19T12:00:00',240,'Scorch','complete',0,'[]')")
            for sid, name, team, tank, tr in (("me1", "Me", 0, "Helio", track), ("f1", "Foe", 1, "Maul", foe_track)):
                s.db.execute("INSERT INTO match_players (match_id, steam_id, name, team, tank) VALUES (?,?,?,?,?)", ("m1", sid, name, team, tank))
                s.db.execute("INSERT INTO timelines VALUES (?,?,?,?)", ("m1", name, json.dumps([[0, 1000]]), json.dumps(tr)))
            shots_list = [
                # Foe shoots me from the east while I face east (hull 0 deg): a front hit, a bounce.
                {"t": 10.0, "end": 10.5, "x0": 3000.0, "y0": 0.0, "z0": 200.0, "x1": 0.0, "y1": 0.0, "z1": 150.0, "by": "Foe", "ammo": "Standard", "blocked": True},
                # I shoot the foe from the west.
                {"t": 12.0, "end": 12.5, "x0": 0.0, "y0": 0.0, "z0": 200.0, "x1": 3000.0, "y1": 0.0, "z1": 150.0, "by": "Me", "ammo": "Standard", "blocked": True},
            ]
            ori = {"Me": [[float(t), 0.0, 0.0, 0.0, 0.0] for t in range(0, 30)], "Foe": [[float(t), 180.0, 180.0, 0.0, 0.0] for t in range(0, 30)]}
            # My track breaks with no shell near; the foe's engine just as my second shell gets through.
            shots_list.append({"t": 20.0, "end": 20.5, "x0": 0.0, "y0": 0.0, "z0": 200.0, "x1": 3000.0, "y1": 0.0, "z1": 150.0, "by": "Me", "ammo": "Standard"})
            s.db.execute("UPDATE timelines SET health='[[0, 1000], [20.55, 900]]' WHERE name='Foe'")
            cues = {"players": ["Me", "Foe"], "tags": ["Module.Track.Destruct", "Module.Engine.Destruct", "Vehicle.Fire"], "ev": [[5.0, 0, 0], [20.6, 1, 1], [20.6, 1, 2]]}
            s.db.execute("INSERT INTO match_extra VALUES (?,?)", ("m1", json.dumps({"telemetry": {"shots": shots_list, "orientations": ori, "cue_log": cues}})))
        out = shots.armor_summary(s.db, "me1")
        self.assertEqual(out["matches"], 1)
        mine, theirs = out["perspectives"]["taken"]["Helio"]["crits"], out["perspectives"]["fired"]["Maul"]["crits"]
        self.assertEqual((mine["n"], mine["lives"], mine["broke"], mine["kinds"][0]["kind"], mine["by"]), (1, 1, 0, "track", []))
        self.assertIsNone(mine["kinds"][0]["others"])   # nobody else drove it
        self.assertEqual((theirs["n"], theirs["landed"], theirs["broke"], theirs["kinds"][0]["kind"]), (1, 2, 1, "engine"))
        taken, fired, everyone = (out["perspectives"][k] for k in ("taken", "fired", "all"))
        self.assertEqual(list(taken), ["Helio"])
        self.assertEqual(list(fired), ["Maul"])
        self.assertEqual(sorted(everyone), ["Helio", "Maul"])
        self.assertEqual(taken["Helio"]["bounces"], 1)
        self.assertEqual(taken["Helio"]["cells"][0]["zone"], "Front")
        self.assertEqual(fired["Maul"]["cells"][0]["zone"], "Front")
        self.assertEqual(fired["Maul"]["n"], 2)

    def test_filters_and_the_win_loss_split(self):
        s = store.Store(":memory:")
        self.addCleanup(s.db.close)
        still = lambda x: json.dumps([[float(t), x, 0.0] for t in range(30)])
        shot = {"t": 10.0, "end": 10.5, "x0": 3000.0, "y0": 0.0, "z0": 200.0, "x1": 0.0, "y1": 0.0, "z1": 150.0, "by": "Foe", "ammo": "Standard", "blocked": True}
        with s.db:   # a win on Scorch today, a loss on Fields ten days before, and one without a result
            for mid, at, name, winner in (("m1", "2026-12-19", "Scorch", 0), ("m2", "2026-12-09", "Fields", 1), ("m3", "2026-12-18", "Fields", None)):
                s.db.execute("INSERT INTO replays (sha256, archive_path, match_id, extractor_version) VALUES (?,?,?,17)", (mid, mid, mid))
                s.db.execute("INSERT INTO matches (match_id, replay_sha256, started_at, duration_s, map, status, winning_team, warnings) VALUES (?,?,?,240,?,'complete',?,'[]')", (mid, mid, at + "T12:00:00", name, winner))
                for sid, who, team, tank, x in (("me1", "Me", 0, "Helio", 0.0), ("f1", "Foe", 1, "Maul", 3000.0)):
                    s.db.execute("INSERT INTO match_players (match_id, steam_id, name, team, tank) VALUES (?,?,?,?,?)", (mid, sid, who, team, tank))
                    s.db.execute("INSERT INTO timelines VALUES (?,?,?,?)", (mid, who, json.dumps([[0, 1000]]), still(x)))
                s.db.execute("INSERT INTO match_extra VALUES (?,?)", (mid, json.dumps({"telemetry": {"shots": [shot]}})))
        now = datetime(2026, 12, 19, 18, tzinfo=timezone.utc)
        every = shots.armor_summary(s.db, "me1", now=now)
        self.assertEqual((every["matches"], every["results"]), (3, {"win": 1, "loss": 1, "none": 1}))
        self.assertEqual([every["versus"][k]["taken"]["Helio"]["n"] for k in ("win", "loss")], [1, 1])   # the unknown one is in neither
        for f, matches in (({"days": 7}, 2), ({"result": "win"}, 1), ({"result": "loss"}, 1), ({"map_name": "Fields"}, 2), ({"match_id": "m2"}, 1), ({"result": "win", "map_name": "Fields"}, 0)):
            out = shots.armor_summary(s.db, "me1", now=now, **f)
            self.assertEqual((out["matches"], out["matches_all"]), (matches, 3), f)

    def test_turret_joint_is_read_from_its_bind_matrix(self):
        turned = lambda *t: struct.pack("<16f", 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, *t, 1)
        blob = turned(0, 0, 0) + turned(1.36, -2.7, 0)
        j = {"skins": [{"joints": [0, 1], "inverseBindMatrices": 0}], "nodes": [{"name": "jnt_hull"}, {"name": "jnt_turret"}]}
        j.update(bufferViews=[{"byteOffset": 0}], accessors=[{"bufferView": 0}])
        self.assertEqual(armormodel._joint(j, blob, 0, "jnt_turret"), [-136, 270, 0])
        j["nodes"][1]["name"] = "jnt_gun"
        self.assertIsNone(armormodel._joint(j, blob, 0, "jnt_turret"))
        self.assertIsNone(armormodel._joint({}, blob, 0, "jnt_turret"))

    def test_empty_database_gives_none(self):
        s = store.Store(":memory:")
        self.addCleanup(s.db.close)
        self.assertIsNone(shots.armor_summary(s.db, None))


if __name__ == "__main__":
    unittest.main()
