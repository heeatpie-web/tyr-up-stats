"""Runtime fixes for two decoder bugs, plus the raw data the newer extraction needs.

vendor/tyr_replay must stay as it is, so everything here is patched in while a replay is
decoded and put back afterwards, like extract._fast does. Findings from the replay dig:

1. Spawn bunches. When a new actor's location is sent unquantized (bShouldQuantize = 0) its
   rotation is three doubles, not three quantized shorts. The decoder read 192 bits wrong and
   lost the whole open bunch: every tank pawn and nearly every shell spawn.
2. Ability system. The subobject name `AbilitySystemComponent` matched the engine's base
   class table (75 properties) and not `TyrAbilitySystemComponent` (83), so its RPC handles
   and some property handles were read at the wrong width.

`handle_rows` also files rows under their property handle, because the attribute sets
(TyrAttributeSetAbilityResource, VehicleStats, Health) repeat the names BaseValue and
CurrentValue, which the decoder's (class, name) key merges.
"""
import contextlib
import sys
from collections import defaultdict

# Attribute-set classes whose repeated field names need the handle number to tell apart.
HANDLE_CLASSES = frozenset({"TyrAttributeSetAbilityResource", "TyrAttributeSetVehicleStats", "TyrAttributeSetHealth"})

# RPCs read on top of the decoder's own list. The first two exist since extractor version 4;
# the cue and trail RPCs need the ability-system fix to have names at all.
EXTRA_RPCS = frozenset({
    "StatTags", "TeamTags",
    "NetMulticast_InvokeGameplayCueExecuted_WithParams", "NetMulticast_InvokeGameplayCueAdded_WithParams",
    "MulticastExecuteGameplayCueOnOwner", "MulticastStartVisualTrail",
    # Since extractor version 14: your own active effects (a fast array) and the effect behind an effect-spec cue.
    "ActiveGameplayEffects", "NetMulticast_InvokeGameplayCueExecuted_FromSpec",
    "NetMulticast_InvokeGameplayCueAddedAndWhileActive_FromSpec", "NetMulticast_InvokeGameplayCueAdded_FromSpec",
})
RPC_CAP = 60000  # per RPC name; the decoder's own 5000 cuts long matches short


def _lookup_patch(original):
    def lookup(self, key, raw_path=None):
        if key == "AbilitySystemComponent" and "TyrAbilitySystemComponent" in self.groups_by_class:
            key = "TyrAbilitySystemComponent"
        return original(self, key, raw_path)
    return lookup


def _spawn_patches(decoder):
    """Location, scale and velocity of a new actor each read a quantize bit; the rotation
    that follows the location is doubles when the location was not quantized."""
    original_vector, original_rotation = decoder.conditionally_quantized_vector, decoder.BitReader.read_rotation_short
    unquantized = [False]

    def vector(bits, default):
        if not bits.read_bit():
            unquantized[0] = False
            return default
        quantize = bits.read_bit()
        unquantized[0] = not quantize
        return bits.read_packed_vector(10, 24) if quantize else (bits.f64(), bits.f64(), bits.f64())

    def rotation(self):
        # Only the spawn's own rotation: movement reading calls this method too.
        if unquantized[0] and sys._getframe(1).f_code.co_name == "process_bunch_payload":
            unquantized[0] = False
            return (self.f64(), self.f64(), self.f64())
        return original_rotation(self)
    return original_vector, original_rotation, vector, rotation


def _handle_patch(decoder, original):
    cache = {}

    def receive(bits, group, state, ch, enable_checksum=True):
        start = bits.pos
        original(bits, group, state, ch, enable_checksum)
        path = group["path"]
        wanted = cache.get(path)
        if wanted is None:
            wanted = cache[path] = decoder.class_key(path) in HANDLE_CLASSES
        if not wanted:
            return
        end, rows = bits.pos, state.__dict__.setdefault("handle_rows", defaultdict(list))
        bits.pos = start
        if enable_checksum:
            bits.read_bit()
        cls, when = decoder.class_key(path), round(state.time, 3)
        while True:  # the original read the same bits to the end, so this cannot run short
            handle = bits.int_packed()
            if handle == 0:
                break
            size = bits.int_packed()
            rows[(cls, handle - 1)].append((when, ch.index, ch.actor_guid, size, bits.read_bits_bytes(size) if size else b""))
        bits.pos = end
    return receive


@contextlib.contextmanager
def patched(decoder, spawn=True, abilities=True, handles=True):
    """Apply the fixes to the decoder module for the length of one decode()."""
    saved = {"vector": decoder.conditionally_quantized_vector, "rotation": decoder.BitReader.read_rotation_short,
             "lookup": decoder.State._lookup_class, "receive": decoder.receive_properties,
             "names": decoder.EVENT_RPC_NAMES, "cap": decoder.EVENT_RPC_CAP}
    try:
        if spawn:
            _, _, vector, rotation = _spawn_patches(decoder)
            decoder.conditionally_quantized_vector, decoder.BitReader.read_rotation_short = vector, rotation
        if abilities:
            decoder.State._lookup_class = _lookup_patch(saved["lookup"])
        if handles:
            decoder.receive_properties = _handle_patch(decoder, saved["receive"])
        decoder.EVENT_RPC_NAMES = saved["names"] | EXTRA_RPCS
        decoder.EVENT_RPC_CAP = max(saved["cap"], RPC_CAP)
        yield
    finally:
        decoder.conditionally_quantized_vector, decoder.BitReader.read_rotation_short = saved["vector"], saved["rotation"]
        decoder.State._lookup_class = saved["lookup"]
        decoder.receive_properties = saved["receive"]
        decoder.EVENT_RPC_NAMES, decoder.EVENT_RPC_CAP = saved["names"], saved["cap"]
