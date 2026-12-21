"""Internal tank codenames -> the names players see (from tyrstats.com/vehicles)."""

DISPLAY = {
    "Blink": "Alecto", "CanOpener": "Arbalest", "Burn": "Pyre", "Bush": "Ark", "Sonar": "Atlas",
    "Deadeye": "Deadeye", "Brawler": "Fortis", "Vanguard": "Fuse", "Slow": "Helio",
    "Vtol": "Ikarus", "Drone": "Kestrel", "Ram": "Maul", "Stealth": "Phantom",
    "Ranger": "Ranger", "Wall": "Rook", "Seeker": "Seeker", "Recall": "Tempest",
    "Terrapin": "Terrapin", "Sentinel": "Tricera", "Healer": "Valor",
}

PREFIX = "Gameplay.Vehicle."
ARCHETYPE_ALIASES = {"SentinelTank": "Sentinel", "SlowZone": "Slow"}
_ARCHETYPE_SUFFIXES = ("_Proxy", "_Lowpoly", "_Destroyed")


def display_name(codename):
    """The official name first, because tanks get renamed. New tanks show their
    codename until the game data is updated."""
    from .gamedata import catalog
    known = catalog()["tanks"].get(codename)
    return known["name"] if known else DISPLAY.get(codename, codename)


def codename_from_tag(tag):
    return tag[len(PREFIX):] if tag and tag.startswith(PREFIX) else None


def codename_from_archetype(path):
    """Extract a known tank codename from a pawn's blueprint archetypePath
    (e.g. 'Default__BP_Drone_Lowpoly_C' -> 'Drone'), or None if unknown."""
    if not path:
        return None
    name = path.rsplit("/", 1)[-1].removeprefix("Default__")
    if not name.startswith("BP_") or not name.endswith("_C"):
        return None
    base = name[3:-2]
    for suffix in _ARCHETYPE_SUFFIXES:
        if base.endswith(suffix):
            base = base[:-len(suffix)]
            break
    from .gamedata import catalog
    known = DISPLAY.keys() | catalog()["tanks"].keys()
    if base in known:
        return base
    alias = ARCHETYPE_ALIASES.get(base)
    return alias if alias in known else None


def codename_from_scoreboard(table, tank_idx):
    """The scoreboard holds only the low 5 bits of the tank's tag index.
    Use it when the full tag is missing, and only if one tank fits."""
    if tank_idx is None:
        return None
    hits = {codename_from_tag(name) for index, name in table.items()
            if name.startswith(PREFIX) and index % 32 == tank_idx}
    return hits.pop() if len(hits) == 1 else None
