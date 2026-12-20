"""Tests for the Armor page data: impact zones per tank and point of view."""
import json
import unittest

from tyr_tracker import shots, store


def _shot(outcome, target_tank, part, zone, *, me_target=False, me_fired=False, by_tank="Maul", ammo="Standard",
          angle="straight", rng="close", exact_panel=False, blocked=False, panel=None):
    return {"outcome": outcome, "target_tank": target_tank, "part": part, "zone": zone, "me_target": me_target,
            "me_fired": me_fired, "by_tank": by_tank, "ammo": ammo, "angle_band": angle, "range_band": rng,
            "exact_panel": exact_panel, "blocked_exact": blocked,
            "panel": panel if panel is not None else (f"{part} {zone}" if part else zone), "plate_angle": 10, "dist_m": 50.0,
            "speed0": None, "pitch0": None}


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
            s.db.execute("INSERT INTO match_extra VALUES (?,?)", ("m1", json.dumps({"telemetry": {"shots": shots_list, "orientations": ori}})))
        out = shots.armor_summary(s.db, "me1")
        self.assertEqual(out["matches"], 1)
        taken, fired, everyone = (out["perspectives"][k] for k in ("taken", "fired", "all"))
        self.assertEqual(list(taken), ["Helio"])
        self.assertEqual(list(fired), ["Maul"])
        self.assertEqual(sorted(everyone), ["Helio", "Maul"])
        self.assertEqual(taken["Helio"]["bounces"], 1)
        self.assertEqual(taken["Helio"]["cells"][0]["zone"], "Front")
        self.assertEqual(fired["Maul"]["cells"][0]["zone"], "Front")
        self.assertEqual(fired["Maul"]["n"], 1)

    def test_empty_database_gives_none(self):
        s = store.Store(":memory:")
        self.addCleanup(s.db.close)
        self.assertIsNone(shots.armor_summary(s.db, None))


if __name__ == "__main__":
    unittest.main()
