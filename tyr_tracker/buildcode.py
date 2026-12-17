"""Tyr's own build codes (the text the game's loadout export and import use).

Layout: "TYR01_" + base64url of (int32 size, zlib data). Unpacked it is Unreal's
binary format: tank tag, component tags, ammo tags, an int, the build's name,
then the talent tree (tank tag, name, version, and points per talent).
The layout was worked out by the MIT-licensed tyr-planner and tyrhq projects.
"""
import base64
import re
import struct
import zlib

PREFIX = "TYR01_"
LIMIT = 1 << 16  # a real build is under 2 KB; refuse anything that unpacks huge
FIND = re.compile(r"TYR01_[A-Za-z0-9_-]{20,4000}")
# Websites and chat apps often turn "--" into one long dash, which breaks a code.
DASHES = {"\u2013": "--", "\u2014": "---", "\u2011": "-", "\u2212": "-"}


class BadCode(ValueError):
    """The text isn't a usable build code. The message is safe to show."""


class _Reader:
    def __init__(self, data):
        self.data, self.at = data, 0

    def take(self, size):
        if size < 0 or self.at + size > len(self.data):
            raise BadCode("This build code is cut short or damaged.")
        self.at += size
        return self.data[self.at - size:self.at]

    def int(self):
        return struct.unpack("<i", self.take(4))[0]

    def text(self):
        size = self.int()  # negative means UTF-16
        raw = self.take(-size * 2 if size < 0 else size)
        return raw.decode("utf-16-le" if size < 0 else "latin-1", "replace").rstrip("\0")

    def list(self, read):
        count = self.int()
        if not 0 <= count <= 256:
            raise BadCode("This build code is damaged.")
        return [read() for _ in range(count)]


def repair(text):
    for dash, plain in DASHES.items():
        text = text.replace(dash, plain)
    return text


def decode(code):
    body = repair(code.strip())
    if not FIND.fullmatch(body):
        raise BadCode("That isn't a Tyr build code. They start with TYR01_.")
    body = body[len(PREFIX):]
    try:
        packed = base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))
        size = struct.unpack("<i", packed[:4])[0]
        unpack = zlib.decompressobj()
        data = unpack.decompress(packed[4:], LIMIT)
    except (ValueError, struct.error, zlib.error):
        raise BadCode("This build code is cut short or damaged.") from None
    if len(data) != size or not unpack.eof:
        raise BadCode("This build code is cut short or damaged.")
    read = _Reader(data)
    build = {"tank": read.text(), "components": read.list(read.text), "ammo": read.list(read.text),
             "unused": read.int(), "name": read.text(), "tree_tank": read.text(), "tree_name": read.text(),
             "tree_version": read.int(), "talents": read.list(lambda: (read.text(), read.int()))}
    if read.at != len(data):
        raise BadCode("This build code has extra data this app doesn't understand.")
    return build


def encode(build):
    def text(value):
        if not value:
            return struct.pack("<i", 0)
        value += "\0"
        if value.isascii():
            return struct.pack("<i", len(value)) + value.encode("ascii")
        raw = value.encode("utf-16-le")
        return struct.pack("<i", -(len(raw) // 2)) + raw

    def many(items, write):
        return struct.pack("<i", len(items)) + b"".join(map(write, items))

    data = b"".join((
        text(build["tank"]), many(build["components"], text), many(build["ammo"], text),
        struct.pack("<i", build.get("unused", 0)), text(build["name"]), text(build.get("tree_tank") or build["tank"]),
        text(build.get("tree_name", "")), struct.pack("<i", build["tree_version"]),
        many(build["talents"], lambda t: text(t[0]) + struct.pack("<i", t[1]))))
    packed = struct.pack("<i", len(data)) + zlib.compress(data)
    return PREFIX + base64.urlsafe_b64encode(packed).decode().rstrip("=")


def find_codes(text):
    """Every distinct build code in some pasted text, in order."""
    return list(dict.fromkeys(FIND.findall(repair(text))))
