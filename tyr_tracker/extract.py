"""Read one replay file into a plain dict. No database, no file writes."""
import importlib
import re
import sys
from pathlib import Path

from . import detail, tags, tanks

# Raise this when the output changes, so `reprocess` knows what is out of date.
EXTRACTOR_VERSION = 5

_VENDOR = str(Path(__file__).resolve().parent.parent / "vendor")


def _decoder():
    if _VENDOR not in sys.path:
        sys.path.insert(0, _VENDOR)
    # The package also exports a *function* called decode, hence import_module.
    return importlib.import_module("tyr_replay.decode")


def map_name(level):
    """'/TyrMapWindValley/Maps/Map_WindValley' -> 'Wind Valley'. A reworked map
    keeps its name in the game, so 'Map_Core_V2' is still 'Core'."""
    name = re.sub(r"^Map_", "", (level or "").rsplit("/", 1)[-1])
    name = re.sub(r"_V\d+$", "", name)
    return re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", name) or None


def extract(path):
    decoder = _decoder()
    detail.capture_everything(decoder)
    res, state, _ = decoder.decode(str(path))
    detail.repair_links(decoder, state)
    winner, _ = decoder.derive_match_result(state)
    # "Last stand" only names the team that was losing when the replay stopped, which is
    # the result only if the replay reached the end. The scoreboard proves that it did.
    if winner is None and state.endgame_stats:
        winner, _ = decoder.derive_last_stand_winner(state)
    match = build_match(res, state, decoder.collect_player_roster(state), winner)
    match["deaths"] = detail.collect(decoder, state, match["players"])
    lost = sum(d["x"] is None for d in match["deaths"])
    if lost:
        match["warnings"].append(f"no map position for {lost} of {len(match['deaths'])} deaths")
    return match


def build_match(res, state, roster, winner):
    info, header = res["info"], res["header"] or {}
    table = tags.tag_table(state)
    level = ((header.get("levels") or [{}])[0]).get("name")
    mode = tags.tag_name(table, state.match_meta.get("gameModeTag"))
    sandbox = "sandbox" in (level or "").lower()
    scoreboard = state.endgame_stats or []
    by_name = {p["name"]: p for p in roster}
    rows = {row["name"]: row for row in scoreboard}
    warnings = []

    players = []
    for name in dict.fromkeys([*rows, *by_name]):
        row, who = rows.get(name, {}), by_name.get(name, {})
        tag_tank = tanks.codename_from_tag(tags.tag_name(table, who.get("vehicle_tag")))
        idx, tag_idx = row.get("tankIdx"), tags.tag_index(who.get("vehicle_tag"))
        if idx is not None and tag_idx is not None and tag_idx % 32 != idx:
            warnings.append(f"tank ID mismatch for {name}")
            tank = None
        else:
            tank = tag_tank or tanks.codename_from_scoreboard(table, idx)
        players.append({
            "name": name,
            "steam_id": str(who["steam_id"]) if who.get("steam_id") else None,
            "clan": who.get("clan"),
            "team": row.get("team", who.get("team_id")),
            "party_id": row.get("partyId"),
            "tank": tank,
            "main_talent": tags.tag_name(table, who.get("keystone_tag")),
            # None means "not recorded", which is not the same as 0.
            "kills": row.get("kills"),
            "damage": row.get("damage"),
            "blocked": row.get("blocked"),
            "assist": row.get("assist"),
        })

    if not table:
        warnings.append("no tag table in replay; tank and talent names unavailable")
    if scoreboard:
        kills = sum(row.get("kills") or 0 for row in scoreboard)
        deaths = len(state.death_events or [])
        if kills != deaths:
            warnings.append(f"scoreboard has {kills} kills but {deaths} deaths were recorded")
    missing = sum(p["tank"] is None for p in players)
    if players and missing:
        warnings.append(f"tank unknown for {missing} of {len(players)} players")

    # The end-of-match scoreboard only reaches a replay if you stayed to the end, but
    # the winner can still be known without it (for example when a team was wiped out).
    if sandbox:
        status = "sandbox"
    elif scoreboard or winner is not None:
        status = "complete"
    else:
        status = "no_scoreboard"
    replay_guid = header.get("guid")
    return {
        "match_id": state.match_meta.get("matchDetailsId") or f"replay:{replay_guid}",
        "started_at": info.get("timestampIso"),  # the PC's local time
        "duration_s": round((info.get("lengthInMs") or 0) / 1000, 1),
        "game_version": info.get("changelist"),
        "map": map_name(level),
        "mode": mode.rsplit(".", 1)[-1] if mode else None,
        "winning_team": winner,
        "status": status,
        "warnings": warnings,
        "players": players,
    }
