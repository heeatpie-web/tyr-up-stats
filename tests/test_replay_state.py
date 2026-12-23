"""Energy, shots, effective stats, cues, driving state, aim, clock and zone timers, from
synthetic decoder state in the shapes measured in real replays. No real names or data."""
import struct
import unittest
from types import SimpleNamespace

from tyr_tracker import detail, extract, insights, replay_state as rs

DECODER = extract._decoder()
F32 = lambda v: struct.pack("<f", v)
F64 = lambda v: struct.pack("<d", v)
TABLE = {10: "GameplayCue.Module.Gun.Destruct", 11: "GameplayCue.Module.Track.Destruct", 12: "GameplayCue.Pickup.Ammo",
         13: "GameplayCue.Vehicle.LastStand.Initial", 14: "GameplayCue.Vehicle.Scraping", 15: "GameplayCue.CommanderAbilities.Ram",
         16: "GameplayCue.Vehicle.Impact", 20: "Gameplay.Event.WhileInBush", 21: "Gameplay.Event.WhileStationary",
         22: "Gameplay.Abilities.Rooted"}


class Bits:
    def __init__(self):
        self.bits = []

    def int(self, value, n):
        self.bits += [(value >> i) & 1 for i in range(n)]
        return self

    def bit(self, value):
        return self.int(int(value), 1)

    def packed(self, value):
        while True:
            more = value >= 128
            self.int((value & 127) << 1 | more, 8)
            value >>= 7
            if not more:
                return self

    def done(self):
        data = bytearray((len(self.bits) + 7) // 8)
        for i, b in enumerate(self.bits):
            data[i >> 3] |= b << (i & 7)
        return bytes(data), len(self.bits)


def cue(tag):
    out = Bits().int(0, 17).bit(1).packed(tag)
    return out.done()


def tag_list(*tags):
    out = Bits().int(len(tags), 5)
    for tag in tags:
        out.bit(1).packed(tag)
    return out.done()


def row(t, actor, value, bits=32, ch=1):
    return (t, ch, actor, bits, value)


def fake(rows=None, handles=None, rpcs=None, deaths=(), duration=100.0, tracks=None):
    """A decoded replay with Ann (recorder, PlayerState 10, pawn 100) and Bo (11, pawn 101)."""
    state = SimpleNamespace(
        player_identity={1: {"class": "BP_TyrPlayerState_C", "name": "Ann", "actorGuid": 10},
                         2: {"class": "BP_TyrPlayerState_C", "name": "Bo", "actorGuid": 11}},
        avatar_links=[(1.0, 10, 100), (1.0, 11, 101)], channel_opens=[{"ch": 5, "actorGuid": 10}], owner_only_channels={5},
        raw_prop_samples=rows or {}, event_rpcs=rpcs or {}, handle_rows=handles or {}, groups_by_path={})
    tracks = tracks or {"Ann": [(t, 0, 0) for t in range(0, 101, 2)], "Bo": [(t, 0, 0) for t in range(10, 41, 2)]}
    match = {"duration_s": duration, "deaths": list(deaths),
             "players": [{"name": n, "tank": "Slow", "team": i, "track": tracks[n]} for i, n in enumerate(("Ann", "Bo"))]}
    return state, match, rs.Context(state, match, TABLE)


class Energy(unittest.TestCase):
    def test_a_drop_of_the_cost_is_a_cast_and_regeneration_is_not(self):
        points = [(0, 60), (5, 62), (10, 30), (11, 31), (20, 60), (21, 28)]
        casts = rs.find_casts(points, [(0, 30)])
        self.assertEqual([(t, round(s)) for t, s in casts], [(10, 32), (21, 32)])

    def test_drops_smaller_than_most_of_the_cost_do_not_count(self):
        self.assertEqual(rs.find_casts([(0, 60), (1, 45)], [(0, 30)]), [])

    def test_the_cost_in_force_at_the_time_is_used(self):
        points = [(0, 60), (10, 50), (20, 40)]
        self.assertEqual([t for t, _ in rs.find_casts(points, [(0, 40), (15, 10)])], [20])

    def test_split_drops_are_one_cast(self):
        self.assertEqual(len(rs.find_casts([(0, 90), (1, 70), (1.3, 50), (9, 51)], [(0, 28)])), 1)

    def test_collect(self):
        handles = {("TyrAttributeSetAbilityResource", 3): [row(0.2, 10, F32(63.0)), row(40.04, 10, F32(30.0)), row(50, 11, F32(20.0))],
                   ("TyrAttributeSetAbilityResource", 1): [row(0.2, 11, F32(130.0))],
                   ("TyrAttributeSetVehicleStats", 23): [row(0.2, 10, F32(33.0)), row(0.2, 11, F32(25.0))]}
        _, _, ctx = fake(handles=handles)
        out = rs.collect_energy(ctx)
        self.assertEqual(out["Ann"]["casts"], [40.0])
        self.assertEqual((out["Ann"]["cost"], out["Ann"]["spent"], out["Ann"]["pts"][0]), (33, 33, [0.2, 63]))
        self.assertEqual((out["Bo"]["max"], out["Bo"]["casts"]), (130, []))

    def test_energy_stops_at_the_death(self):
        handles = {("TyrAttributeSetAbilityResource", 3): [row(0.2, 11, F32(60.0)), row(20, 11, F32(30.0)), row(70, 11, F32(0.0))],
                   ("TyrAttributeSetVehicleStats", 23): [row(0.2, 11, F32(25.0))]}
        _, _, ctx = fake(handles=handles, deaths=[{"victim": "Bo", "t": 30.0}])
        self.assertEqual(rs.collect_energy(ctx)["Bo"]["pts"], [[0.2, 60], [20, 30]])


class ShellBlocks(unittest.TestCase):
    def test_the_blocks_left_in_terrapins_shell(self):
        key = ("TyrAttributeSetTerrapin", "CurrentValue")
        _, _, ctx = fake(rows={key: [row(10.0, 10, F32(3)), row(12.04, 10, F32(1)), row(12.04, 10, F32(1)), row(27.5, 10, F32(0)), row(27.5, 10, F32(0)),
                                     row(5.0, 99, F32(3)), row(6.0, 11, F32(float("nan")))]})
        self.assertEqual(rs.collect_shell_blocks(ctx), {"Ann": [[10.0, 3], [12.0, 1], [27.5, 0]]})


class Build(unittest.TestCase):
    def test_current_against_base(self):
        handles = {("TyrAttributeSetVehicleStats", 10): [row(0.2, 10, F32(9.0))], ("TyrAttributeSetVehicleStats", 11): [row(0.2, 10, F32(8.1)), row(50, 10, F32(9.0))],
                   ("TyrAttributeSetVehicleStats", 28): [row(0.2, 11, F32(300.0))], ("TyrAttributeSetVehicleStats", 29): [row(0.2, 11, F32(312.0))],
                   ("TyrAttributeSetHealth", 0): [row(0.2, 10, F32(1000.0))], ("TyrAttributeSetHealth", 1): [row(0.2, 10, F32(1260.0))]}
        _, _, ctx = fake(handles=handles)
        out = rs.collect_build(ctx)
        self.assertEqual(out["Ann"], {"ReloadTime": [8.1, 9], "MaxHealth": [1260, 1000]})
        self.assertEqual(out["Bo"], {"ShellDamage": [312, 300]})

    def test_unmatched_handles_are_ignored(self):
        _, _, ctx = fake(handles={("TyrAttributeSetVehicleStats", 40): [row(0.2, 10, F32(1.0))]})
        self.assertEqual(rs.collect_build(ctx), {})


class Cues(unittest.TestCase):
    def rpc(self, t, actor, tag):
        payload, bits = cue(tag)
        return (t, 1, actor, "TyrAbilitySystemComponent", bits, payload)

    def test_crits_pickups_collisions_and_abilities_are_attributed_to_the_carrier(self):
        rpcs = {"NetMulticast_InvokeGameplayCueExecuted_WithParams": [
            self.rpc(5.0, 10, 10), self.rpc(6.0, 11, 11), self.rpc(7.0, 11, 12), self.rpc(8.0, 10, 15), self.rpc(9.0, 10, 16),
            self.rpc(10.0, 10, 14), self.rpc(10.5, 10, 14)]}
        state, _, ctx = fake(rpcs=rpcs)
        out = rs.collect_cues(DECODER, ctx)
        self.assertEqual(out["crits"], {"Ann": {"gun": 1}, "Bo": {"track": 1}})
        self.assertEqual(out["counts"], {"Ann": {"Vehicle.Scraping": 2}})
        kinds = {out["players"][p] + ":" + out["tags"][k] for _, p, k in out["ev"]}
        self.assertEqual(kinds, {"Ann:Module.Gun.Destruct", "Bo:Module.Track.Destruct", "Bo:Pickup.Ammo",
                                 "Ann:CommanderAbilities.Ram", "Ann:Vehicle.Impact"})

    def test_last_stand_is_never_kept(self):
        rpcs = {"NetMulticast_InvokeGameplayCueAdded_WithParams": [self.rpc(5.0, 10, 13)]}
        _, _, ctx = fake(rpcs=rpcs)
        out = rs.collect_cues(DECODER, ctx)
        self.assertEqual((out["ev"], out["crits"], out["counts"]), ([], {}, {}))
        self.assertNotIn("LastStand", str(out))

    def test_the_same_cue_twice_in_a_blink_is_one(self):
        rpcs = {"NetMulticast_InvokeGameplayCueExecuted_WithParams": [self.rpc(5.0, 10, 10)],
                "NetMulticast_InvokeGameplayCueAdded_WithParams": [self.rpc(5.1, 10, 10)]}
        _, _, ctx = fake(rpcs=rpcs)
        self.assertEqual(rs.collect_cues(DECODER, ctx)["crits"], {"Ann": {"gun": 1}})

    def test_actors_that_are_not_players_are_skipped(self):
        _, _, ctx = fake(rpcs={"NetMulticast_InvokeGameplayCueExecuted_WithParams": [self.rpc(5.0, 999, 10)]})
        self.assertEqual(rs.collect_cues(DECODER, ctx)["ev"], [])


class DrivingState(unittest.TestCase):
    def rows(self):
        return {("TyrAbilitySystemComponent", "ReplicatedLooseTags"): [
            (0.0, 1, 10, *reversed(tag_list(20, 21))[::-1]), (10.0, 1, 10, *tag_list(21)[::-1][::-1]), (20.0, 1, 10, *tag_list(20)[::-1][::-1])]}

    def test_windows_and_overlap(self):
        self.assertEqual(rs._windows([(0, True), (5, False), (8, True)], bool, 10), [[0, 5], [8, 10]])
        self.assertEqual(rs._overlap([[0, 5], [8, 10]], [[3, 9]]), 3.0)

    def test_time_in_state_counts_only_the_time_seen(self):
        seq = [(0.0, {"Gameplay.Event.WhileInBush"}), (10.0, set()), (20.0, {"Gameplay.Event.WhileInBush"})]
        out = rs.time_in_state(seq, [[0, 5], [8, 12], [18, 30]], 30)
        self.assertEqual((out["seen"], out["bush"], out["still"]), (21, 17, 0))

    def test_seen_spans_follow_the_track(self):
        _, _, ctx = fake(tracks={"Ann": [(0, 0, 0), (2, 0, 0), (4, 0, 0), (20, 0, 0), (22, 0, 0)], "Bo": []}, deaths=[{"victim": "Ann", "t": 21.0}])
        self.assertEqual(ctx.seen("Ann"), [[0, 4], [20, 21.0]])
        self.assertEqual(ctx.seen("Bo"), [])

    def test_collect_states(self):
        payloads = [(0.0, tag_list(20, 21)), (10.0, tag_list(21)), (20.0, tag_list(20))]
        rows = {("TyrAbilitySystemComponent", "ReplicatedLooseTags"): [(t, 1, 10, bits, data) for t, (data, bits) in payloads]}
        state, _, ctx = fake(rows=rows)
        totals, steps = rs.collect_states(DECODER, ctx)
        self.assertEqual(totals["Ann"]["bush"], 10 + 80)  # 0-10 and 20-100
        self.assertEqual(totals["Ann"]["still"], 20)
        self.assertEqual([bits for _, bits in steps["Ann"]], [1 | 2, 2, 1])

    def test_the_reload_bit_joins_the_driving_bits(self):
        merged = rs._merge_state({"Ann": [(0, 2), (10, 3)]}, {"Ann": [(5, 1), (8, 0)]})
        self.assertEqual(merged["Ann"], [(0, 2), (5, 2 | rs.RELOAD_BIT), (8, 2), (10, 3)])


class Guns(unittest.TestCase):
    def test_reload_windows_and_waits(self):
        rows = {("TyrAmmunitionComponent", "State"): [(t, 1, 100, 3, bytes([v])) for t, v in
                                                       [(2, 0), (10, 1), (17, 0), (30, 2), (32, 0), (40, 3), (44, 0), (50, 1)]]}
        _, _, ctx = fake(rows=rows)
        out, steps = rs.collect_ammo(DECODER, ctx)
        self.assertEqual(out["Ann"]["reload"], [[10, 17], [30, 32], [50, 100]])
        self.assertEqual(out["Ann"]["waits"], [[40, 44]])

    def test_muzzle_origin_of_a_trail(self):
        # 17 header bits, then a quantized vector: a 7-bit size field (8 bits a component, scaled), x, y, z
        payload, bits = Bits().int(0, 17).int(8 | 1 << 6, 7).int(100, 8).int(50, 8).int(0, 8).done()
        _, _, ctx = fake(rpcs={"MulticastStartVisualTrail": [(3.0, 1, 100, "BPC_ShellFiringComponent_C", bits, payload)]})
        found = rs.collect_trails(DECODER, ctx)
        self.assertEqual(found, [{"t": 3.0, "by": "Ann", "x": 100, "y": 50}])

    def test_recorder_shots_join_the_shell_list(self):
        shots = [{"t": 10.0, "end": 11.0, "x0": 1, "y0": 2, "x1": 3, "y1": 4, "ammo": "Standard", "by": "Ann", "exact": True},
                 {"t": 20.0, "end": 21.0, "x0": 1, "y0": 2, "x1": 3, "y1": 4, "ammo": "Standard", "by": "Bo", "exact": True}]
        trails = [{"t": 10.2, "by": "Ann", "x": 5, "y": 6}, {"t": 30.0, "by": "Ann", "x": 7, "y": 8}, {"t": 30.0, "by": "Bo", "x": 9, "y": 9}]
        out = rs.merge_recorder_shots(shots, trails, "Ann", lambda name, t: 90.4)
        self.assertEqual([(s["t"], s["by"], s.get("rec")) for s in out], [(10.0, "Ann", True), (20.0, "Bo", None), (30.0, "Ann", True)])
        muzzle = out[2]
        self.assertEqual((muzzle["x0"], muzzle["y0"], muzzle["x1"], muzzle["y1"], muzzle["az"]), (7, 8, None, None, 90))
        self.assertEqual(shots[0].get("rec"), None)  # the input is not changed


class Turret(unittest.TestCase):
    def test_low_twelve_bits_are_the_yaw_against_the_hull(self):
        self.assertEqual(rs.turret_relative((2048).to_bytes(3, "little")), 0)
        self.assertEqual(rs.turret_relative((3072).to_bytes(3, "little")), 90)
        self.assertEqual(rs.turret_relative((0).to_bytes(3, "little")), -180)
        # the upper twelve bits (pitch, not validated) never change it
        self.assertEqual(rs.turret_relative((2048 | 0xFFF000).to_bytes(3, "little")), 0)

    def test_world_aim_is_hull_plus_turret(self):
        aim = {"Ann": {"t0": 0, "step": 2, "rel": [0, 90, None], "hull": [10, 350, 0]}}
        at = rs.aim_lookup(aim)
        self.assertEqual((at("Ann", 0), at("Ann", 2), at("Ann", 4), at("Bo", 0), at("Ann", 99)), (10, 80, None, None, None))


class Clock(unittest.TestCase):
    def test_clock_and_world_offset(self):
        g = "BP_TyrGameState_C"
        rows = {(g, "MatchTime"): [(t, 1, 5, 64, F64(v)) for t, v in [(6.4, 9.0), (8.4, 7.0), (46.5, 569.0), (47.5, 568.0)]],
                (g, "ReplicatedWorldTimeSecondsDouble"): [(t, 1, 5, 64, F64(t + 109.0)) for t in (1.0, 2.0, 3.0)]}
        out = rs.collect_clock(SimpleNamespace(raw_prop_samples=rows))
        self.assertEqual(out, {"t0": 46.5, "left0": 569, "world": 109.0})

    def test_no_clock(self):
        self.assertIsNone(rs.collect_clock(SimpleNamespace(raw_prop_samples={})))

    def test_zone_timers_and_capture_progress(self):
        rows = {("BP_HealZone_C", "CurrentCaptureTimer"): [(t, 1, 7, 64, F64(v)) for t, v in
                                                            [(10.0, 9.5), (11.0, 8.5), (12.0, 0.0), (13.0, 0.0), (30.0, 9.0), (30.5, 8.8)]],
                ("BP_CaptureZone_C", "CapturePoints"): [(t, 1, 8, 32, struct.pack("<i", v)) for t, v in [(5.0, 1), (6.0, 2)]],
                ("BP_CaptureZone_C", "PubTeamID"): [(1.0, 1, 8, 32, struct.pack("<i", 1))]}
        out = rs.collect_objectives(DECODER, SimpleNamespace(raw_prop_samples=rows))
        self.assertEqual(out["timers"], [{"kind": "heal", "t": 10.0, "end": 13.0, "low": 0.0}, {"kind": "heal", "t": 30.0, "end": 30.5, "low": 8.8}])
        self.assertEqual(out["capture"], [{"team": 1, "points": [[5.0, 1], [6.0, 2]]}])

    def test_capture_zone_negative_team_id_is_signed(self):
        rows = {("BP_CaptureZone_C", "CapturePoints"): [(5.0, 1, 8, 32, struct.pack("<i", 1))],
                ("BP_CaptureZone_C", "PubTeamID"): [(1.0, 1, 8, 32, struct.pack("<i", -1))]}
        out = rs.collect_objectives(DECODER, SimpleNamespace(raw_prop_samples=rows))
        self.assertEqual(out["capture"], [{"team": -1, "points": [[5.0, 1]]}])


class Samples(unittest.TestCase):
    def test_energy_and_state_columns(self):
        m = {"duration_s": 20.0, "phase_start": 3.0, "deaths": [], "players": [
            {"name": "Ann", "team": 1, "track": [(t, 1000 * t, 0) for t in range(0, 21)], "health": [(0.5, 2000)]},
            {"name": "Cy", "team": 0, "track": [(t, 0, 5) for t in range(4, 9)], "health": [(0.5, 900)]}],
             "series": {"energy": {"Ann": [(0.0, 50), (9.0, 20)]}, "state": {"Ann": [(0, 2), (7, 1 | rs.RELOAD_BIT)], "Cy": [(0, 2)]}}}
        rows = detail.samples(m, {})
        by_t = {r[0]: r for r in rows["Ann"]}
        self.assertEqual(len(detail.SAMPLE_COLUMNS), len(by_t[4]))
        self.assertEqual((by_t[4][10], by_t[8][10], by_t[10][10]), (50, 50, 20))
        self.assertEqual((by_t[4][11], by_t[8][11]), (2, 1 | rs.RELOAD_BIT))
        cy = {r[0]: r for r in rows["Cy"]}
        self.assertEqual((cy[6][10], cy[6][11]), (None, 2))
        self.assertIsNone(cy[14][11])  # position unknown: the state could be stale


class Insights(unittest.TestCase):
    def rows(self, state, energy=50, n=20):
        return [(2 * i, 0, 0, 1000, 0, 0, None, None, None, 30, energy, state) for i in range(n)]

    def test_state_shares_come_from_the_state_bits(self):
        rows = [(2 * i, 0, 0, 1000, 0, 0, None, None, None, 30, 40 + i, rs.STATE_TAGS["bush"][1] if i < 5 else rs.RELOAD_BIT) for i in range(20)]
        out = insights.player_metrics(rows, 0, None, True)
        self.assertEqual((out["bush_share"], out["reload_share"], out["still_share"]), (0.25, 0.75, 0.0))
        self.assertEqual(out["energy_mid"], 50)

    def test_bits_match_replay_state(self):
        self.assertEqual((insights.BUSH, insights.STILL, insights.RELOADING),
                         (rs.STATE_TAGS["bush"][1], rs.STATE_TAGS["still"][1], rs.RELOAD_BIT))

    def test_enemies_and_short_stays_have_no_state_figures(self):
        self.assertIsNone(insights.player_metrics(self.rows(1), 0, None, False)["bush_share"])
        self.assertIsNone(insights.player_metrics(self.rows(1, n=10), 0, None, True)["bush_share"])
        self.assertIsNone(insights.player_metrics(self.rows(None, energy=None), 0, None, True)["energy_mid"])

    def test_old_ten_column_rows_still_work(self):
        rows = [r[:10] for r in self.rows(1)]
        self.assertIsNone(insights.player_metrics(rows, 0, None, True)["bush_share"])

    def test_crits_a_minute(self):
        self.assertEqual(insights.crit_metrics({"Ann": {"gun": 1, "track": 2}}, "Ann", 180), {"crits_pm": 1.0})
        self.assertEqual(insights.crit_metrics({"Ann": {"gun": 1}}, "Bo", 180), {"crits_pm": 0.0})
        self.assertEqual(insights.crit_metrics({}, "Bo", 180), {"crits_pm": None})
        self.assertEqual(insights.crit_metrics({"Ann": {"gun": 1}}, "Ann", 30), {"crits_pm": None})


if __name__ == "__main__":
    unittest.main()
