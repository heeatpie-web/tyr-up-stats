"""Turn the raw gameplay tag values in a replay into names.

Tag numbers change between game versions, but every replay carries its own
number -> name table. Reading names from there avoids a table per version.
"""

TAG_TABLE = "NetworkGameplayTagNodeIndex"
NO_TAG = 917503  # raw value the game sends for "nothing selected"


def tag_index(raw):
    """Raw replicated value -> tag index, or None if unset or malformed.

    Bit 0 is a flag. The rest is an Unreal packed int: in each byte, bit 0
    means "another byte follows" and bits 1-7 are the value, low group first.
    """
    if raw is None or raw == NO_TAG or raw < 0:
        return None
    rest, value, shift = raw >> 1, 0, 0
    for _ in range(5):
        byte = rest & 0xFF
        value |= (byte >> 1) << shift
        if not byte & 1:
            return value
        shift += 7
        rest >>= 8
    return None


def tag_table(state):
    return dict(state.groups_by_path.get(TAG_TABLE, {}).get("fields") or {})


def tag_name(table, raw):
    index = tag_index(raw)
    return table.get(index) if index is not None else None
