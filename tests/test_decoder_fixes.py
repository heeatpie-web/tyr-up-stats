"""The runtime fixes for the vendored decoder, on bit buffers written by hand in the shapes the
decoder reads. No replay is needed, and no real data is in here."""
import struct
import unittest
from types import SimpleNamespace

from tyr_tracker import decoder_fixes, extract

DECODER = extract._decoder()


class Bits:
    """Writes bits the way the decoder's BitReader reads them: lowest bit first."""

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

    def double(self, value):
        return self.int(struct.unpack("<Q", struct.pack("<d", value))[0], 64)

    def reader(self):
        data = bytearray((len(self.bits) + 7) // 8)
        for i, b in enumerate(self.bits):
            data[i >> 3] |= b << (i & 7)
        return DECODER.BitReader(bytes(data), len(self.bits))


def process_bunch_payload(bits):
    """Reads a spawn's location and rotation in the order the decoder does. The name matters:
    the patch only takes over a rotation read made by a function with this name."""
    loc = DECODER.conditionally_quantized_vector(bits, (0.0, 0.0, 0.0))
    rot = bits.read_rotation_short() if bits.read_bit() else (0.0, 0.0, 0.0)
    return loc, rot


def elsewhere(bits):
    return bits.read_rotation_short()


class SpawnRotation(unittest.TestCase):
    def unquantized(self):
        return Bits().bit(1).bit(0).double(100.5).double(-200.25).double(300.0).bit(1).double(10.0).double(-170.0).double(0.5)

    def test_unquantized_location_means_three_doubles(self):
        reader = self.unquantized().reader()
        with decoder_fixes.patched(DECODER):
            loc, rot = process_bunch_payload(reader)
        self.assertEqual((loc, rot), ((100.5, -200.25, 300.0), (10.0, -170.0, 0.5)))
        self.assertTrue(reader.at_end())

    def test_quantized_location_keeps_the_short_rotation(self):
        class Quantized(DECODER.BitReader):
            def read_packed_vector(self, scale, max_bits):  # the vector's own layout is not under test
                return (1.0, 2.0, 3.0)
        bits = Bits().bit(1).bit(1).bit(1).bit(1).int(16384, 16).bit(0).bit(0)  # serialized, quantized, rotation sent, pitch
        reader = Quantized(*self._raw(bits))
        with decoder_fixes.patched(DECODER):
            loc, rot = process_bunch_payload(reader)
        self.assertEqual((loc, rot), ((1.0, 2.0, 3.0), (90.0, 0.0, 0.0)))
        self.assertTrue(reader.at_end())

    def _raw(self, bits):
        data = bytearray((len(bits.bits) + 7) // 8)
        for i, b in enumerate(bits.bits):
            data[i >> 3] |= b << (i & 7)
        return bytes(data), len(bits.bits)

    def test_a_location_that_was_not_sent_leaves_the_short_rotation(self):
        reader = Bits().bit(0).bit(1).bit(1).int(16384, 16).bit(0).bit(0).reader()
        with decoder_fixes.patched(DECODER):
            loc, rot = process_bunch_payload(reader)
        self.assertEqual((loc, rot), ((0.0, 0.0, 0.0), (90.0, 0.0, 0.0)))

    def test_without_the_patch_the_rotation_is_read_as_shorts(self):
        reader = self.unquantized().reader()
        loc, rot = process_bunch_payload(reader)
        self.assertEqual(loc, (100.5, -200.25, 300.0))
        self.assertNotEqual(rot, (10.0, -170.0, 0.5))  # the old bug: 48 bits read as shorts

    def test_other_callers_of_the_rotation_reader_are_untouched(self):
        with decoder_fixes.patched(DECODER):
            process_bunch_payload(self.unquantized().reader())
            rot = elsewhere(Bits().bit(1).int(16384, 16).bit(0).bit(0).reader())
        self.assertEqual(rot, (90.0, 0.0, 0.0))

    def test_everything_is_put_back(self):
        before = (DECODER.conditionally_quantized_vector, DECODER.BitReader.read_rotation_short, DECODER.State._lookup_class,
                  DECODER.receive_properties, DECODER.EVENT_RPC_NAMES, DECODER.EVENT_RPC_CAP)
        with decoder_fixes.patched(DECODER):
            self.assertIn("MulticastStartVisualTrail", DECODER.EVENT_RPC_NAMES)
            self.assertGreaterEqual(DECODER.EVENT_RPC_CAP, decoder_fixes.RPC_CAP)
        after = (DECODER.conditionally_quantized_vector, DECODER.BitReader.read_rotation_short, DECODER.State._lookup_class,
                 DECODER.receive_properties, DECODER.EVENT_RPC_NAMES, DECODER.EVENT_RPC_CAP)
        self.assertEqual(before, after)

    def test_put_back_after_an_error(self):
        before = DECODER.State._lookup_class
        with self.assertRaises(ValueError):
            with decoder_fixes.patched(DECODER):
                raise ValueError
        self.assertIs(DECODER.State._lookup_class, before)


class AbilityLookup(unittest.TestCase):
    def state(self, *classes):
        state = DECODER.State()
        for name in classes:
            state.groups_by_class[name] = {"path": f"/Script/{name}", "num": 1, "fields": {}}
        return state

    def test_the_tyr_class_is_used_when_it_exists(self):
        state = self.state("AbilitySystemComponent", "TyrAbilitySystemComponent")
        with decoder_fixes.patched(DECODER):
            found = state._lookup_class("AbilitySystemComponent")
        self.assertIs(found, state.groups_by_class["TyrAbilitySystemComponent"])

    def test_the_old_class_is_used_until_the_tyr_one_has_arrived(self):
        state = self.state("AbilitySystemComponent")
        with decoder_fixes.patched(DECODER):
            first = state._lookup_class("AbilitySystemComponent")
            state.groups_by_class["TyrAbilitySystemComponent"] = {"path": "/Script/TyrAbilitySystemComponent", "num": 1, "fields": {}}
            later = state._lookup_class("AbilitySystemComponent")
        self.assertIs(first, state.groups_by_class["AbilitySystemComponent"])
        self.assertIs(later, state.groups_by_class["TyrAbilitySystemComponent"])

    def test_other_classes_and_the_unpatched_lookup_are_unchanged(self):
        state = self.state("AbilitySystemComponent", "TyrAbilitySystemComponent", "TyrAmmunitionComponent")
        self.assertIs(state._lookup_class("AbilitySystemComponent"), state.groups_by_class["AbilitySystemComponent"])
        with decoder_fixes.patched(DECODER):
            self.assertIs(state._lookup_class("TyrAmmunitionComponent"), state.groups_by_class["TyrAmmunitionComponent"])


class HandleRows(unittest.TestCase):
    def props(self, *items):
        """A property block: a checksum bit, then handle (1-based), bit size and payload, and a 0."""
        out = Bits().bit(0)
        for handle, value in items:
            out.packed(handle + 1).packed(32).int(struct.unpack("<I", struct.pack("<f", value))[0], 32)
        return out.packed(0).reader()

    def receive(self, path, items):
        state, group = DECODER.State(), {"path": path, "num": 100, "fields": {3: "CurrentValue", 5: "Other"}}
        state.time = 12.3456
        ch = SimpleNamespace(index=7, actor_guid=42)
        DECODER.CAPTURE_ALL_PROPS = True
        try:
            with decoder_fixes.patched(DECODER):
                reader = self.props(*items)
                DECODER.receive_properties(reader, group, state, ch)
                self.assertTrue(reader.at_end())  # the position is back where the decoder left it
        finally:
            DECODER.CAPTURE_ALL_PROPS = False
        return state

    def test_attribute_sets_are_filed_by_handle(self):
        state = self.receive("/Script/Tyr.TyrAttributeSetAbilityResource", [(3, 63.0), (5, 7.5)])
        rows = state.handle_rows
        self.assertEqual(sorted(rows), [("TyrAttributeSetAbilityResource", 3), ("TyrAttributeSetAbilityResource", 5)])
        t, ch, actor, bits, payload = rows[("TyrAttributeSetAbilityResource", 3)][0]
        self.assertEqual((t, ch, actor, bits, struct.unpack("<f", payload)[0]), (12.346, 7, 42, 32, 63.0))
        # the decoder's own (class, name) capture is unchanged
        self.assertEqual(len(state.raw_prop_samples[("TyrAttributeSetAbilityResource", "CurrentValue")]), 1)

    def test_other_classes_are_not_filed(self):
        state = self.receive("/Script/Tyr.BP_SomethingElse_C", [(3, 1.0)])
        self.assertFalse(getattr(state, "handle_rows", {}))

    def test_nothing_is_filed_when_the_decoder_fails(self):
        state, group = DECODER.State(), {"path": "/Script/Tyr.TyrAttributeSetHealth", "num": 2, "fields": {}}
        ch = SimpleNamespace(index=1, actor_guid=1)
        with decoder_fixes.patched(DECODER):
            with self.assertRaises(DECODER.DecodeError):
                DECODER.receive_properties(self.props((9, 1.0)), group, state, ch)
        self.assertFalse(getattr(state, "handle_rows", {}))


if __name__ == "__main__":
    unittest.main()
