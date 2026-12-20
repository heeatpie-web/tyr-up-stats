"""When components fire: the recorder's active effects, effect-spec cues, component tags, cues and
PowerConverter's heal, from synthetic decoder state in the shapes measured in real replays."""
import struct
import unittest

from tyr_tracker import replay_state as rs

try:
    from .test_replay_state import DECODER, TABLE, Bits, fake, row, tag_list
except ImportError:  # discovered from inside the tests folder
    from test_replay_state import DECODER, TABLE, Bits, fake, row, tag_list

COMPONENT_TABLE = {**TABLE, 30: "GameplayCue.Components.DriftSparker", 40: "Gameplay.Components.CoreAmp", 41: "Gameplay.Components.CoreAmp.Buff",
                   42: "Gameplay.Components.HullBellows", 43: "Gameplay.Components.PowerConverter", 44: "Gameplay.Components.Bulkheads",
                   45: "Gameplay.Components.CascadeGate", 46: "Gameplay.Components.HotChamber"}
PATHS = {200: "Default__GE_MaxHealth_C", 201: "Default__GE_Components_Bulkheads_C", 202: "Default__GE_Components_CoreAmpBuff_C",
         203: "Default__GE_Components_CascadeGateActivationEffect_C", 204: "Default__GE_Components_CascadeGateBuff_C",
         205: "Default__GE_Components_ExtendedGearing_Timer_C", 206: "Default__GE_Components_HullBellowsHeal_C",
         207: "Default__GE_AmmunitionHit_CoreAmpAbilityResourceGrant_C", 208: "Default__GE_Components_HotChamberTimed_C"}
F32 = lambda v: struct.pack("<f", v)


def effect_update(removed=(), items=()):
    """An ActiveGameplayEffects update: flag bit, key, base key, counts, removed ids, then
    (id, [(handle, size, value bits)]) per changed effect, each property list ended by handle 0."""
    out = Bits().bit(0).int(5, 32).int(3, 32).int(len(removed), 32).int(len(items), 32)
    for key in removed:
        out.int(key, 32)
    for key, guid, duration, *start in items:
        out.int(key, 32)
        out.packed(rs.EFFECT_DEF_HANDLE).packed(16).packed(guid)  # a packed value of 128 to 16383 is two bytes, 16 bits
        out.packed(rs.EFFECT_DURATION_HANDLE).packed(32).int(struct.unpack("<I", F32(duration))[0], 32)
        if start:
            out.packed(rs.EFFECT_START_HANDLE).packed(32).int(struct.unpack("<I", F32(start[0]))[0], 32)
        out.packed(0)
    return out.done()


def spec_cue(guid):
    return Bits().int(0, rs.SPEC_EFFECT_BIT).packed(guid).done()


def cue_payload(tag):
    return Bits().int(0, rs.CUE_HEADER).bit(1).packed(tag).done()


def build(rpcs=None, rows=None, duration=100.0, table=None, deaths=()):
    state, match, ctx = fake(rows=rows, rpcs=rpcs, duration=duration, deaths=deaths)
    state.guid_paths = dict(PATHS)
    ctx.table = table or COMPONENT_TABLE
    return state, match, ctx


def rpc(t, actor, payload):
    data, bits = payload
    return (t, 1, actor, "TyrAbilitySystemComponent", bits, data)


class Reading(unittest.TestCase):
    def test_an_update_reads_its_removed_ids_and_effects(self):
        data, bits = effect_update(removed=[4, 9], items=[(7, 202, -1.0), (8, 203, 0.2)])
        removed, items = rs.parse_active_effects(DECODER, data, bits, PATHS)
        self.assertEqual(removed, [4, 9])
        self.assertEqual([(i["id"], i["effect"], round(i["duration"], 2)) for i in items],
                         [(7, "GE_Components_CoreAmpBuff", -1.0), (8, "GE_Components_CascadeGateActivationEffect", 0.2)])

    def test_a_broken_update_is_ignored(self):
        data, bits = effect_update(items=[(7, 202, -1.0)])
        self.assertIsNone(rs.parse_active_effects(DECODER, data, bits - 60, PATHS))
        self.assertIsNone(rs.parse_active_effects(DECODER, b"", 0, PATHS))

    def test_effects_become_components(self):
        names = rs.component_names(COMPONENT_TABLE)
        self.assertEqual(rs.classify_effect("GE_Components_CoreAmpBuff", names)[0], "CoreAmp")
        self.assertEqual(rs.classify_effect("GE_Components_HotChamberTimed", names)[0], "HotChamber")  # by name
        self.assertIsNone(rs.classify_effect("GE_Components_ExtendedGearing_Timer", names))  # a timer is not a trigger
        self.assertIsNone(rs.classify_effect("GE_MaxHealth", names))
        self.assertFalse(rs.classify_effect("GE_AmmunitionHit_CoreAmpAbilityResourceGrant", names)[2])  # a payoff is not counted


class Events(unittest.TestCase):
    def test_your_effects_give_times_and_how_long_they_lasted(self):
        rpcs = {rs.ACTIVE_EFFECTS: [
            rpc(1.0, 10, effect_update(items=[(1, 200, -1.0), (2, 201, -1.0)])),           # the loadout, not triggers
            rpc(20.0, 10, effect_update(items=[(3, 202, -1.0), (4, 203, 0.2), (5, 204, 15.0), (6, 205, 10.0)])),
            rpc(21.0, 10, effect_update(items=[(3, 202, -1.0)])),                          # a refresh of a live effect
            rpc(24.5, 10, effect_update(removed=[3]))]}
        _, _, ctx = build(rpcs=rpcs)
        found = rs.collect_component_events(DECODER, ctx)
        events = found["events"]["Ann"]
        self.assertEqual([(e["t"], e["component"]) for e in events],
                         [(20.0, "CascadeGate"), (20.0, "CascadeGate"), (20.0, "CoreAmp")])
        armed = next(e for e in events if e["component"] == "CoreAmp")
        self.assertEqual(armed["end"], 24.5)
        self.assertEqual(found["counts"]["Ann"], {"CascadeGate": 1, "CoreAmp": 1})  # the boost window is listed, not counted
        self.assertEqual(found["sources"]["Ann"], ["effect"])

    def test_an_id_listed_again_with_a_new_start_time_is_a_new_trigger(self):
        rpcs = {rs.ACTIVE_EFFECTS: [
            rpc(1.0, 10, effect_update(items=[(1, 200, -1.0)])),
            rpc(20.0, 10, effect_update(items=[(3, 202, -1.0, 120.0)])),
            rpc(21.0, 10, effect_update(items=[(3, 202, -1.0, 120.0)])),   # the same application again
            rpc(40.0, 10, effect_update(items=[(3, 202, -1.0, 140.0)]))]}  # applied again, the removal was never seen
        _, _, ctx = build(rpcs=rpcs)
        events = rs.collect_component_events(DECODER, ctx)["events"]["Ann"]
        self.assertEqual([(e["t"], e.get("end")) for e in events], [(20.0, 40.0), (40.0, None)])

    def test_hull_bellows_counts_heals_not_stacks(self):
        names = rs.component_names(COMPONENT_TABLE)
        self.assertFalse(rs.classify_effect("GE_Components_HullBellowsStackTracker", names)[2])
        self.assertTrue(rs.classify_effect("GE_Components_HullBellowsHeal", names)[2])

    def test_an_effect_spec_cue_names_the_effect_behind_it(self):
        rpcs = {"NetMulticast_InvokeGameplayCueExecuted_FromSpec": [
            rpc(30.0, 11, spec_cue(206)), rpc(31.0, 11, spec_cue(207)), rpc(32.0, 11, spec_cue(200))]}
        _, _, ctx = build(rpcs=rpcs)
        found = rs.collect_component_events(DECODER, ctx)
        self.assertEqual([(e["t"], e["component"]) for e in found["events"]["Bo"]], [(30.0, "HullBellows"), (31.0, "CoreAmp")])
        self.assertEqual(found["counts"]["Bo"], {"HullBellows": 1})

    def test_a_component_tag_appearing_is_a_trigger(self):
        tags = "MinimalReplicationTags"
        samples = {("TyrAbilitySystemComponent", tags): [
            row(5.0, 11, *tag_list(40, 42)), row(50.0, 11, *tag_list(40, 41, 42)), row(58.0, 11, *tag_list(40, 42))]}
        _, _, ctx = build(rows=samples)
        found = rs.collect_component_events(DECODER, ctx)
        self.assertEqual(found["events"]["Bo"], [{"t": 50.0, "component": "CoreAmp", "how": "next shot armed", "end": 58.0}])
        self.assertEqual(found["sources"]["Bo"], ["tag"])

    def test_cues_win_and_nothing_is_counted_twice(self):
        tags = "MinimalReplicationTags"
        samples = {("TyrAbilitySystemComponent", tags): [row(5.0, 11, *tag_list()), row(50.0, 11, *tag_list(41)), row(58.0, 11, *tag_list())]}
        rpcs = {"NetMulticast_InvokeGameplayCueExecuted_WithParams": [rpc(12.0, 11, cue_payload(30)), rpc(13.0, 11, cue_payload(30))],
                "NetMulticast_InvokeGameplayCueExecuted_FromSpec": [rpc(50.1, 11, spec_cue(207)), rpc(51.0, 11, spec_cue(202))]}
        _, _, ctx = build(rows=samples, rpcs=rpcs)
        found = rs.collect_component_events(DECODER, ctx)
        self.assertEqual(found["counts"]["Bo"], {"CoreAmp": 1, "DriftSparker": 2})
        kinds = sorted((e["t"], e["component"]) for e in found["events"]["Bo"])
        self.assertIn((50.1, "CoreAmp"), kinds)  # the payoff stays in the list

    def test_events_after_a_death_are_dropped(self):
        rpcs = {rs.ACTIVE_EFFECTS: [rpc(1.0, 10, effect_update(items=[(1, 200, -1.0)])), rpc(60.0, 10, effect_update(items=[(3, 202, -1.0)]))]}
        _, _, ctx = build(rpcs=rpcs, deaths=[{"victim": "Ann", "t": 40.0}])
        self.assertEqual(rs.collect_component_events(DECODER, ctx)["events"], {})

    def test_new_counts_never_change_the_cue_counts(self):
        cues = {"component_triggers": {"Bo": {"DriftSparker": 5}}}
        rs.merge_component_counts(cues, {"counts": {"Bo": {"DriftSparker": 9, "CoreAmp": 2}, "Ann": {"CoreAmp": 1}}})
        self.assertEqual(cues["component_triggers"], {"Bo": {"DriftSparker": 5, "CoreAmp": 2}, "Ann": {"CoreAmp": 1}})

    def test_power_converter_heals_the_cost_of_each_cast(self):
        samples = {("TyrAbilitySystemComponent", "MinimalReplicationTags"): [row(2.0, 10, *tag_list(43))],
                   ("TyrAttributeSetHealth", "CurrentValue"): [row(9.0, 10, F32(1000)), row(20.2, 10, F32(1029)), row(35.0, 10, F32(1100)),
                                                                row(50.3, 10, F32(1028)), row(50.5, 10, F32(1056))]}
        _, _, ctx = build(rows=samples)
        energy = {"Ann": {"cost": 28.5, "casts": [20.0, 50.2, 80.0]}}
        found = rs.collect_component_events(DECODER, ctx, energy)
        self.assertEqual([e["t"] for e in found["events"]["Ann"]], [20.2, 50.5])   # 80.0 has no health rise, 35.0 is no cast
        self.assertEqual(found["counts"]["Ann"], {"PowerConverter": 2})
        other = {("TyrAbilitySystemComponent", "MinimalReplicationTags"): [row(2.0, 11, *tag_list(43))],
                 ("TyrAttributeSetHealth", "CurrentValue"): [row(9.0, 11, F32(1000)), row(20.2, 11, F32(1029))]}
        _, _, ctx2 = build(rows=other)
        self.assertEqual(rs.collect_component_events(DECODER, ctx2, {"Bo": {"cost": 28.5, "casts": [20.0]}})["events"], {})  # not yours
        no_component = {("TyrAttributeSetHealth", "CurrentValue"): samples[("TyrAttributeSetHealth", "CurrentValue")]}
        _, _, bare = build(rows=no_component)
        self.assertEqual(rs.collect_component_events(DECODER, bare, energy)["events"], {})


if __name__ == "__main__":
    unittest.main()
