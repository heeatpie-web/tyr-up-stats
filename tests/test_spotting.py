"""Spotting and assists: bonus awards, hit chains, disables and the cross-match figures.
All names and numbers here are made up."""
import unittest

from tyr_tracker import insights, spotting, tips


def series(*points):
    """[(t, {column: running total})] from (t, column, value)."""
    out, totals = [], {}
    for t, column, value in points:
        totals[column] = value
        out.append((t, dict(totals)))
    return out


def match():
    players = [{"name": n, "team": t, "track": [(t, x, 0) for t in range(0, 101)]}
               for n, t, x in (("Ann", 0, 0), ("Bo", 0, 5000), ("Cy", 1, 20000), ("Di", 1, 90000))]
    lines = {"Cy": {"spotted": [[10.0, 30.0]], "disabled": {"track": [[20.8, 25.0]]}},
             "Di": {"spotted": [[50.0, 60.0]]}}
    return {"players": players, "duration_s": 100, "deaths": [],
            "telemetry": {"timelines": lines, "player_events": {"Cy": {"spotted_s": 20.0, "spotted_count": 1}}}}


class Collect(unittest.TestCase):
    def setUp(self):
        stats = {
            "Ann": series((10.8, "assist", 100), (21.0, "assist", 250)),   # bonus, then a share of Bo's hit
            "Bo": series((20.5, "damage", 300)),
            "Cy": series((20.5, "damage_taken", 300)),
        }
        self.found = spotting.collect(stats, match())

    def test_bonus_goes_to_the_spot(self):
        spot = next(s for s in self.found["spots"] if s["target"] == "Cy")
        self.assertEqual(spot["spotters"], ["Ann"])
        self.assertEqual(self.found["players"]["Ann"]["spot_bonus"], 100)
        self.assertEqual(self.found["players"]["Ann"]["spots"], 1)
        self.assertEqual(self.found["players"]["Ann"]["first_spot_t"], 10.0)

    def test_damage_share_makes_a_chain(self):
        chain, = self.found["chains"]
        self.assertEqual((chain["attacker"], chain["victim"], chain["amount"]), ("Bo", "Cy", 300))
        self.assertEqual(chain["spotters"], [{"name": "Ann", "credit": 150}])
        self.assertEqual(self.found["players"]["Ann"]["damage_assist"], 150)
        self.assertEqual(self.found["players"]["Ann"]["assist"], 250)

    def test_likely_spotter_only_within_vision_range(self):
        far = next(s for s in self.found["spots"] if s["target"] == "Di")
        self.assertEqual(far["spotters"], [])
        self.assertIsNone(far["likely"])  # Bo is 850 m away, past 400 m

    def test_likely_spotter_when_close(self):
        m = match()
        m["telemetry"]["timelines"]["Cy"]["spotted"] = [[40.0, 45.0]]
        found = spotting.collect({"Bo": series((1.0, "damage", 1))}, m)
        spot = next(s for s in found["spots"] if s["target"] == "Cy")
        self.assertEqual((spot["likely"], spot["dist_m"]), ("Bo", 150))

    def test_disable_names_the_attacker(self):
        d, = self.found["disables"]
        self.assertEqual((d["kind"], d["victim"], d["by"], d["spotted"]), ("track", "Cy", "Bo", True))

    def test_team_counts_and_blind(self):
        self.assertEqual(self.found["team_spotted"]["0"][:3], [[10.0, 1], [30.0, 0], [50.0, 1]])
        self.assertEqual(self.found["team_spotted"]["1"], [])
        self.assertEqual(sorted(self.found["blind"]), ["Ann", "Bo"])
        self.assertTrue(self.found["estimated"])

    def test_nothing_known_is_empty(self):
        self.assertEqual(spotting.collect({}, {"players": [], "telemetry": {}}), {})


class Cross(unittest.TestCase):
    def test_metrics_need_a_minute(self):
        self.assertIsNone(insights.spotting_metrics({}, 0, "Ann", 500, 30)["assist_pm"])

    def test_metrics(self):
        got = insights.spotting_metrics({"Ann": {"spots": 3, "assisted_damage": 600, "first_spot_t": 40}}, 30, "Ann", 300, 120)
        self.assertEqual(got, {"assist_pm": 150, "spots_pm": 1.5, "first_spot_s": 10, "assisted_dmg_pm": 300})

    def test_unknown_scoreboard_stays_unknown(self):
        self.assertIsNone(insights.spotting_metrics({}, 0, "Ann", None, 120)["assist_pm"])

    def test_tip_needs_a_gap_to_winners(self):
        def metric(you):
            return {"key": "assist_pm", "shown": True, "thin": False, "scope": "Ram",
                    "winners": {"n": 20, "mid": 300, "low": 200, "high": 400}, "losers": {"n": 20, "mid": 100},
                    "you": {"n": 8, "mid": you}}
        self.assertIn("Spotting", tips.spotting_tip({"by_tank": [], "overall": [metric(120)]})["text"])
        self.assertIsNone(tips.spotting_tip({"by_tank": [], "overall": [metric(250)]}))


class ExtendedTelemetry(unittest.TestCase):
    def test_zone_capture_bonus_attributed(self):
        m = match()
        m["telemetry"]["zones"] = [{"t": 40.0, "kind": "ammo", "x": 100, "y": 100}]
        stats = {"Ann": series((41.0, "assist", 200))}
        found = spotting.collect(stats, m)
        ann = found["players"]["Ann"]
        self.assertEqual(ann["zone_assist"], 200)
        self.assertEqual(ann["zones_captured"], 1)
        self.assertEqual(ann["other_assist"], 0)
        self.assertEqual(ann["disables"], 0)

    def test_multi_spot_bonus_matches_three_spots(self):
        m = match()
        m["players"].append({"name": "Ev", "team": 1, "track": [(t, 25000, 0) for t in range(0, 101)]})
        m["telemetry"]["timelines"] = {
            "Cy": {"spotted": [[10.0, 20.0]]},
            "Di": {"spotted": [[10.2, 20.0]]},
            "Ev": {"spotted": [[10.4, 20.0]]},
        }
        found = spotting.collect({"Ann": series((11.0, "assist", 300))}, m)
        ann = found["players"]["Ann"]
        self.assertEqual((ann["spot_bonus"], ann["spots"], ann["other_assist"]), (300, 3, 0))

    def test_fstring_and_clans(self):
        import struct
        from types import SimpleNamespace
        from tyr_tracker import detail
        utf8 = b"ATLAS" + b"\x00"
        p_utf8 = struct.pack("<i", len(utf8)) + utf8
        utf16 = "Clan\u2605".encode("utf-16-le") + b"\x00\x00"
        p_utf16 = struct.pack("<i", -(len(utf16) // 2)) + utf16
        self.assertEqual(detail._fstring(p_utf8), "ATLAS")
        self.assertEqual(detail._fstring(p_utf16), "Clan\u2605")
        self.assertIsNone(detail._fstring(b"\x01"))
        state = SimpleNamespace(raw_prop_samples={
            (detail.PLAYER_RECORD, "PlayerClan"): [(1.0, 1, 42, len(p_utf8) * 8, p_utf8)]
        })
        self.assertEqual(detail.collect_clans(state, {42: "Ann"}), {"Ann": "ATLAS"})

    def test_gamedata_formatted_and_native_components(self):
        from tyr_tracker import gamedata
        cat = gamedata.catalog()
        if not cat["tanks"]:
            self.skipTest("game data submodule is missing")
        for code, tank in cat["tanks"].items():
            if tank["native_component_levels"]:
                self.assertEqual(len(tank["native_components"]), len(tank["native_component_levels"]), code)
        self.assertTrue(cat["tanks"]["Blink"]["native_components"])
        self.assertTrue(cat["tanks"]["Blink"]["ability_desc"])
        self.assertIn("detection", cat["ammo"]["Silenced"]["modifiers"])
        for coll in (cat["components"], cat["talents"]):
            for key, item in coll.items():
                self.assertNotIn("{", item["text"], key)
                self.assertNotIn("<bold>", item["text"], key)
                self.assertNotIn("by value", item["text"].lower(), key)
        self.assertIn("icons", gamedata.IMAGES)

    def test_batched_spot_and_damage_assist(self):
        m = match()
        stats = {
            "Ann": series((20.8, "assist", 296)),  # 100 spot bonus + 196 damage share (batched)
            "Bo": series((20.5, "damage", 392)),
            "Cy": series((20.5, "damage_taken", 392)),
        }
        m["telemetry"]["timelines"]["Cy"]["spotted"] = [[20.0, 30.0]]
        found = spotting.collect(stats, m)
        ann = found["players"]["Ann"]
        self.assertEqual((ann["spot_bonus"], ann["damage_assist"], ann["other_assist"], ann["spots"]), (100, 196, 0, 1))

    def test_capture_zones_and_blocked_events(self):
        import struct
        from types import SimpleNamespace
        from tyr_tracker import detail
        state = SimpleNamespace(
            raw_prop_samples={
                ("BP_CaptureZone_C", "PubTeamID"): [(0.1, 3, 13, 32, struct.pack("<i", 1))],
                ("BP_CaptureZone_C", "CapturePoints"): [(82.3, 4, 13, 32, struct.pack("<i", 1)), (84.5, 4, 13, 32, struct.pack("<i", 3))],
                ("BP_CaptureZone_C", "NumEnemies"): [(81.8, 4, 13, 32, struct.pack("<i", 1))],
            },
            event_rpcs={"BroadcastBlockedMessage": [(65.45, 83, 724, "BP_Ammunition_Standard_C", 0, b""),
                                                    (65.45, 83, 724, "BP_Ammunition_Standard_C", 0, b""),
                                                    (70.10, 84, 725, "BP_Ammunition_Standard_C", 0, b"")]},
        )
        caps = detail.collect_capture_zones(state)
        self.assertEqual(len(caps), 1)
        self.assertEqual((caps[0]["team"], caps[0]["max_points"]), (1, 3))
        self.assertEqual(detail.collect_blocked_messages(state), [65.45, 70.1])

    def test_collect_cues_handles_mixed_none_and_name_at_same_time(self):
        from types import SimpleNamespace
        from tyr_tracker import detail

        class FakeReader:
            def __init__(self, payload, bits):
                self.pos = 0
                self._val = payload[0]

            def int_packed(self):
                return self._val

        fake_dec = SimpleNamespace(BitReader=FakeReader)
        table = {1: "GameplayCue.Vehicle.Fire", 2: "GameplayCue.Vehicle.Impact",
                 3: "GameplayCue.CommanderAbilities.Bush", 4: "GameplayCue.Module.Track.Damaged"}
        state = SimpleNamespace(event_rpcs={
            "NetMulticast_InvokeGameplayCueExecuted_WithParams": [
                (10.0, 1, 999, "TyrAbilitySystemComponent", 32, bytes([1])),
                (10.0, 2, 100, "TyrAbilitySystemComponent", 32, bytes([1])),
                (10.0, 3, 999, "TyrAbilitySystemComponent", 32, bytes([2])),
                (10.0, 4, 100, "TyrAbilitySystemComponent", 32, bytes([2])),
                (10.0, 5, 999, "TyrAbilitySystemComponent", 32, bytes([3])),
                (10.0, 6, 100, "TyrAbilitySystemComponent", 32, bytes([3])),
                (10.0, 7, 999, "TyrAbilitySystemComponent", 32, bytes([4])),
                (10.0, 8, 100, "TyrAbilitySystemComponent", 32, bytes([4])),
            ],
            "NetMulticast_InvokeGameplayCueAdded_WithParams": [],
        })
        cues = detail.collect_cues(fake_dec, state, table, {100: "Ann"}, {})
        self.assertEqual(cues["fires"], [[10.0, None], [10.0, "Ann"]])
        self.assertEqual(cues["impacts"], [[10.0, None], [10.0, "Ann"]])
        self.assertEqual(len(cues["ability_cues"]), 2)
        self.assertEqual(len(cues["track_hits"]), 2)

    def test_orientations_decode_hull_and_turret_yaw(self):
        from types import SimpleNamespace
        from tyr_tracker import detail
        # 0x800 (2048) -> 0 deg relative yaw; 0x400 (1024) -> 0 deg pitch; 2958 -> -10 deg pitch
        pl_zero = (0x400800).to_bytes(3, "little")
        pl_p20 = (0x4008e4).to_bytes(3, "little")
        pl_dep10 = ((2958 << 12) | 2048).to_bytes(3, "little")
        self.assertAlmostEqual(detail._turret_rel_yaw(pl_zero, 24), 0.0, places=2)
        self.assertAlmostEqual(detail._turret_rel_yaw(pl_p20, 24), 20.04, places=1)
        self.assertAlmostEqual(detail._turret_rel_yaw_pitch(pl_dep10, 24)[1], -10.0, places=1)
        self.assertIsNone(detail._turret_rel_yaw(b"\x00", 8))

        class FakeDec:
            @staticmethod
            def try_decode_rep_movement(payload, bits):
                return [{"loc": (3000.0, 6000.0, 2500.0), "rot": (0.0, 38.0, 0.0)}]

        state = SimpleNamespace(raw_prop_samples={
            ("BP_Ram_C", "ReplicatedMovement"): [(10.0, 1, 420, 64, b"\x00" * 8), (11.0, 1, 420, 64, b"\x00" * 8)],
            ("BPC_TurretBaseComponent_C", "ReplicatedPitchAndYaw"): [(10.0, 1, 420, 24, pl_p20)],
        })
        ori = detail.collect_orientations(FakeDec, state, {420: "Ann"}, step=0.5)
        self.assertEqual(len(ori["Ann"]), 2)
        self.assertAlmostEqual(ori["Ann"][0][1], 38.0, places=1)
        self.assertAlmostEqual(ori["Ann"][0][2], 58.0, places=1)
        self.assertAlmostEqual(ori["Ann"][0][3], 25.0, places=1)
        self.assertAlmostEqual(ori["Ann"][0][4], 0.0, places=1)
        elev = detail.collect_elevation(FakeDec, state, {420: "Ann"}, cell_cm=3000)
        self.assertEqual((elev["z_min"], elev["z_max"], elev["points"]), (25.0, 25.0, [[3000, 6000, 25.0]]))

    def test_activations_tracks_both_teams_separately(self):
        import json
        from tyr_tracker import analytics, store
        s = store.Store(":memory:")
        self.addCleanup(s.db.close)
        s.db.execute("INSERT INTO replays (sha256, archive_path, imported_at) VALUES ('sha1', 'sha1.replay', '2026-12-18T12:00:00')")
        s.db.execute("INSERT INTO matches (match_id, replay_sha256, started_at, duration_s, map, status, warnings) VALUES ('m1', 'sha1', '2026-12-18T12:00:00', 180, 'Scorch', 'complete', '[]')")
        s.db.executemany(
            "INSERT INTO match_players (match_id, steam_id, name, team, tank) VALUES (?,?,?,?,?)",
            [("m1", "me1", "Ann", 0, "Slow"), ("m1", "foe1", "Bo", 1, "Stealth")],
        )
        s.db.executemany(
            "INSERT INTO build_parts (match_id, name, kind, part) VALUES (?,?,?,?)",
            [("m1", "Ann", "component", "DriftSparker"), ("m1", "Bo", "component", "DriftSparker"), ("m1", "Ann", "component", "Bulkheads")],
        )
        extra = {"telemetry": {"cues": {
            "component_triggers": {"Ann": {"DriftSparker": 4}, "Bo": {"DriftSparker": 6}},
        }}}
        s.db.execute("INSERT INTO match_extra (match_id, data) VALUES ('m1', ?)", (json.dumps(extra),))
        got = analytics.activations(s.db, "me1")
        self.assertEqual(got["matches"], 1)
        ds, = got["components"]
        self.assertEqual((ds["total"], ds["ally_total"], ds["enemy_total"], ds["equipped"], ds["per_equipped"]), (10, 4, 6, 2, 5.0))
        self.assertEqual((got["passive_distinct"], got["passive_equipped"]), (1, 1))

    def test_ability_casts_come_from_energy_and_are_averaged_over_games_in_that_tank(self):
        import json
        from tyr_tracker import analytics, store
        s = store.Store(":memory:")
        self.addCleanup(s.db.close)
        s.db.execute("INSERT INTO replays (sha256, archive_path, imported_at) VALUES ('sha1', 'sha1.replay', '2026-12-18T12:00:00')")
        energy = lambda *casts: {"max": 100, "cost": 30, "pts": [], "casts": list(casts), "spent": 30 * len(casts)}
        games = {
            # Sonar.TargetPinged is on the tank that was found, Aiming is only lining the ability up: neither is a cast.
            "m1": ([("me1", "Ann", 0, "Sonar"), ("foe1", "Bo", 1, "Sonar"), ("foe2", "Cy", 1, "Vtol")],
                   {"energy": {"Ann": energy(20, 50, 80, 110), "Bo": energy(30, 60), "Cy": energy(90)},
                    # Ikarus gets a cooldown as the match starts, before any cast.
                    "player_events": {"Cy": {"abilities": 2}},
                    "cue_log": {"players": ["Ann", "Cy"], "tags": ["CommanderAbilities.Sonar.TargetPinged", "CommanderAbilities.Aiming"], "ev": [[21, 1, 0], [22, 0, 1]]}}),
            "m2": ([("me1", "Ann", 0, "Slow"), ("foe1", "Bo", 1, "Vtol"), ("foe2", "Cy", 1, "Slow")],
                   {"energy": {"Ann": energy(), "Bo": energy(40, 70)}}),   # nothing known about Cy: not a game with 0 casts
        }
        for mid, (players, telemetry) in games.items():
            s.db.execute("INSERT INTO matches (match_id, replay_sha256, started_at, duration_s, map, status, warnings) VALUES (?, 'sha1', '2026-12-18T12:00:00', 180, 'Scorch', 'complete', '[]')", (mid,))
            s.db.executemany("INSERT INTO match_players (match_id, steam_id, name, team, tank) VALUES (?,?,?,?,?)", [(mid, *p) for p in players])
            s.db.execute("INSERT INTO match_extra (match_id, data) VALUES (?, ?)", (mid, json.dumps({"telemetry": telemetry})))
        got = {a["key"]: a for a in analytics.activations(s.db, "me1")["abilities"]}
        self.assertEqual({k: (a["name"], a["total"], a["games"], a["per_game"]) for k, a in got.items()},
                         {"Sonar": ("Atlas: Sonar", 6, 2, 3.0), "Vtol": ("Ikarus: VTOL", 3, 2, 1.5), "Slow": ("Helio: Repulsor", 0, 1, 0.0)})
        self.assertEqual((got["Sonar"]["ally_per_game"], got["Sonar"]["enemy_per_game"], got["Vtol"]["ally_per_game"]), (4.0, 2.0, None))

    def test_ability_high_end_and_your_own_average(self):
        import json
        from tyr_tracker import analytics, store
        s = store.Store(":memory:")
        self.addCleanup(s.db.close)
        s.db.execute("INSERT INTO replays (sha256, archive_path, imported_at) VALUES ('sha1', 'sha1.replay', '2026-12-18T12:00:00')")
        def play(mid, casts):   # you in Helio with one cast, somebody else in Atlas
            s.db.execute("INSERT INTO matches (match_id, replay_sha256, started_at, duration_s, map, status, warnings) VALUES (?, 'sha1', '2026-12-18T12:00:00', 180, 'Scorch', 'complete', '[]')", (mid,))
            s.db.executemany("INSERT INTO match_players (match_id, steam_id, name, team, tank) VALUES (?,?,?,?,?)", [(mid, "me1", "Ann", 0, "Slow"), (mid, "foe1", "Bo", 1, "Sonar")])
            energy = {n: {"max": 100, "cost": 30, "pts": [], "casts": list(range(c)), "spent": 0} for n, c in (("Ann", 1), ("Bo", casts))}
            s.db.execute("INSERT INTO match_extra (match_id, data) VALUES (?, ?)", (mid, json.dumps({"telemetry": {"energy": energy}})))
        for i in range(9):
            play(f"m{i}", i)
        read = lambda: {a["key"]: a for a in analytics.activations(s.db, "me1")["abilities"]}
        self.assertIsNone(read()["Sonar"]["high"], "nine games are too few for a high end")
        play("m9", 40)
        got = read()
        self.assertEqual((got["Sonar"]["high"], got["Sonar"]["most"]), (8, 40), "one odd game must not be the high end")
        self.assertEqual((got["Slow"]["you_per_game"], got["Slow"]["you_games"], got["Sonar"]["you_per_game"], got["Sonar"]["you_games"]), (1.0, 10, None, 0))

    def test_warming_stops_when_the_data_changes_and_gives_way_to_a_page(self):
        import threading
        from tyr_tracker import cache
        done, asked, state = threading.Event(), [], {"version": 1, "busy": 3}
        def work(path):
            if path is None:
                return state["version"]
            asked.append((state["version"], path))
            if len(asked) == 2:
                state["version"] = 2   # a match was imported meanwhile
            if asked.count((2, cache.WARM[-1])):
                done.set()
        def busy():
            state["busy"] -= 1
            return state["busy"] >= 0
        cache.keep_warm(work, every=0.01, busy=busy)
        self.assertTrue(done.wait(5))
        self.assertEqual([p for v, p in asked if v == 1], list(cache.WARM[:2]), "answers for old data are not worked out")
        self.assertEqual([p for v, p in asked if v == 2], list(cache.WARM))
        self.assertLess(state["busy"], 0)

    def test_reactions_use_the_cast_itself_not_the_later_cooldown(self):
        from tyr_tracker import insights
        # Hit at 20 s, cast at 21 s; the cooldown only starts at 40 s, when the ability ends.
        rows = [(t, 0, 0, 100, 0, 200 if t >= 20 else 0, 0, 0, int(t == 40), None, None, None) for t in range(0, 62, 2)]
        self.assertEqual(insights.player_metrics(rows)["react_share"], (0, 1))
        self.assertEqual(insights.player_metrics(rows, casts=[21.0])["react_share"], (1, 1))
        self.assertIsNone(insights.player_metrics(rows, casts=[])["react_share"])

    def test_compositions_class_edge_and_lineups(self):
        from tyr_tracker import analytics, store
        s = store.Store(":memory:")
        self.addCleanup(s.db.close)
        for sha, mid, win in (("s1", "m1", 0), ("s2", "m2", 1), ("s3", "m3", None)):
            s.db.execute("INSERT INTO replays (sha256, archive_path, imported_at) VALUES (?, ?, '2026-12-18T12:00:00')", (sha, f"{sha}.replay"))
            s.db.execute("INSERT INTO matches (match_id, replay_sha256, started_at, duration_s, map, status, winning_team, warnings) VALUES (?, ?, '2026-12-18T12:00:00', 180, 'Scorch', 'complete', ?, '[]')", (mid, sha, win))
        # m1: Team 0 (2 Heavy: Slow+Sentinel) beats Team 1 (2 Light: Blink+Stealth)
        s.db.executemany("INSERT INTO match_players (match_id, steam_id, name, team, tank) VALUES (?,?,?,?,?)", [
            ("m1", "me1", "Ann", 0, "Slow"), ("m1", "a2", "Bo", 0, "Sentinel"),
            ("m1", "e1", "Cy", 1, "Blink"), ("m1", "e2", "Di", 1, "Stealth"),
            # m2: Team 1 (1 Heavy + 1 Med) beats Team 0 (2 Light)
            ("m2", "me1", "Ann", 0, "Blink"), ("m2", "a2", "Bo", 0, "Stealth"),
            ("m2", "e1", "Cy", 1, "Slow"), ("m2", "e2", "Di", 1, "Ranger"),
            # m3: unknown winner, still counted in personal ranged() record
            ("m3", "me1", "Ann", 0, "Slow"), ("m3", "e1", "Cy", 1, "Blink"),
        ])
        got = analytics.compositions(s.db, "me1")
        self.assertEqual((got["matches"], got["team_games"], got["skipped"]), (2, 4, 0))
        heavy = next(x for x in got["by_class_edge"] if x["class"] == "Heavy")
        light = next(x for x in got["by_class_edge"] if x["class"] == "Light")
        self.assertEqual((heavy["wins"], heavy["games"], heavy["rate"]), (2, 2, 1.0))
        self.assertEqual((light["wins"], light["games"], light["rate"]), (0, 2, 0.0))
        # Personal record with More Heavy: 1 win + 1 unknown -> ranged games=2, wins=1, unknown=1
        my_heavy = got["yours"]["Heavy"]["more"]
        self.assertEqual((my_heavy["games"], my_heavy["wins"], my_heavy["unknown"]), (2, 1, 1))


if __name__ == "__main__":
    unittest.main()
