"""Internal tank codenames -> the names players see (from tyrstats.com/vehicles)."""

DISPLAY = {
    "Blink": "Alecto", "CanOpener": "Arbalest", "Bush": "Ark", "Sonar": "Atlas",
    "Deadeye": "Deadeye", "Brawler": "Fortis", "Vanguard": "Fuse", "Slow": "Helio",
    "Vtol": "Ikarus", "Drone": "Kestrel", "Ram": "Maul", "Stealth": "Phantom",
    "Ranger": "Ranger", "Wall": "Rook", "Seeker": "Seeker", "Recall": "Tempest",
    "Terrapin": "Terrapin", "Sentinel": "Tricera", "Healer": "Valor",
}

PREFIX = "Gameplay.Vehicle."


def display_name(codename):
    """New tanks show their codename until DISPLAY is updated."""
    return DISPLAY.get(codename, codename)


def codename_from_tag(tag):
    return tag[len(PREFIX):] if tag and tag.startswith(PREFIX) else None


def codename_from_scoreboard(table, tank_idx):
    """The scoreboard holds only the low 5 bits of the tank's tag index.
    Use it when the full tag is missing, and only if one tank fits."""
    if tank_idx is None:
        return None
    hits = {codename_from_tag(name) for index, name in table.items()
            if name.startswith(PREFIX) and index % 32 == tank_idx}
    return hits.pop() if len(hits) == 1 else None
