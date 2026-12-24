"""Read one replay file into a plain dict. No database, no file writes."""
import functools
import importlib
import re
import sys
import threading
from contextlib import contextmanager
from pathlib import Path

from . import decoder_fixes, detail, loadout, tags, tanks

# Raise this when the output changes, so `reprocess` knows what is out of date.
EXTRACTOR_VERSION = 19

_VENDOR = str(Path(__file__).resolve().parent.parent / "vendor")


def _decoder():
    if _VENDOR not in sys.path:
        sys.path.insert(0, _VENDOR)
    # The package also exports a *function* called decode, hence import_module.
    decoder = importlib.import_module("tyr_replay.decode")
    # Pure string functions called millions of times per replay during class lookup.
    for fn_name, size in (("class_key", 65536), ("_normalize_for_match", 65536), ("_tokenize", 65536)):
        fn = getattr(decoder, fn_name, None)
        if fn and not hasattr(fn, "cache_info"):
            setattr(decoder, fn_name, functools.lru_cache(maxsize=size)(fn))
    return decoder


class _FirstSeen(dict):
    """The decoder's object-path table, also noting when each object first appeared."""

    def __init__(self, state):
        super().__init__()
        self.state, self.first = state, {}

    def __setitem__(self, guid, path):
        if guid not in self.first:
            self.first[guid] = round(self.state.time, 3)
        super().__setitem__(guid, path)


_DECODE_LOCK = threading.Lock()


@contextmanager
def _fast(decoder, capture=False):
    """During decode() only: skip the decoder's own movement reading (detail reads
    movement itself, and the decoder's copy is only used by its own report), note when
    objects first appear, and keep the extra RPCs. Everything is put back afterwards."""
    with _DECODE_LOCK:
        movement, init = decoder.try_decode_rep_movement, decoder.State.__init__
        cap_all = getattr(decoder, "CAPTURE_ALL_PROPS", False)
        cap_per = getattr(decoder, "CAPTURE_PER_KEY", None)

        def state_init(state):
            init(state)
            state.guid_paths = _FirstSeen(state)
        decoder.try_decode_rep_movement = lambda payload, nbits: None
        decoder.State.__init__ = state_init
        if capture:
            detail.capture_everything(decoder)
        try:
            with decoder_fixes.patched(decoder):
                yield
        finally:
            decoder.try_decode_rep_movement, decoder.State.__init__ = movement, init
            decoder.CAPTURE_ALL_PROPS = cap_all
            if cap_per is not None:
                decoder.CAPTURE_PER_KEY = cap_per


def map_name(level):
    """'/TyrMapWindValley/Maps/Map_WindValley' -> 'Wind Valley'. A reworked map
    keeps its name in the game, so 'Map_Core_V2' is still 'Core'."""
    name = re.sub(r"^Map_", "", (level or "").rsplit("/", 1)[-1])
    name = re.sub(r"_V\d+$", "", name)
    return re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", name) or None


def extract(path):
    decoder = _decoder()
    with _fast(decoder, capture=True):
        res, state, _ = decoder.decode(str(path))
    detail.repair_links(decoder, state)
    winner, _ = decoder.derive_match_result(state)
    # "Last stand" only names the team that was losing when the replay stopped, which is
    # the result only if the replay reached the end. The scoreboard proves that it did.
    if winner is None and state.endgame_stats:
        winner, _ = decoder.derive_last_stand_winner(state)
    match = build_match(res, state, decoder.collect_player_roster(state), winner)
    mismatched = {w.removeprefix("tank ID mismatch for ") for w in match["warnings"]
                  if w.startswith("tank ID mismatch for ")}
    if detail.fill_missing_tanks(state, match["players"], skip=mismatched):
        match["warnings"] = [w for w in match["warnings"] if not w.startswith("tank unknown for ")]
        missing = sum(p["tank"] is None for p in match["players"])
        if match["players"] and missing:
            match["warnings"].append(f"tank unknown for {missing} of {len(match['players'])} players")
    match["deaths"] = detail.collect(decoder, state, match["players"])
    stats = detail.add_extras(decoder, state, match)
    won = captured_by(match.get("telemetry"))
    if won is not None and match["status"] != "sandbox":
        match["winning_team"], match["status"] = won, "complete"
    match["loadout"] = loadout.collect(state, match["players"])
    mine = stats.get(match["loadout"]["player"], []) if match["loadout"] else []
    match["my_stats"] = [{"t": t, **totals} for t, totals in detail.downsample(mine)]
    # Every tank every few seconds (store.match_samples), and whose replay it is: only the
    # recorder's team is sent all the time, so routes and tags are complete for that side.
    match["samples"] = detail.samples(match, stats)
    actor = loadout.recorder(state)
    match["recorder"] = next((rec.get("name") for rec in state.player_identity.values()
                              if actor is not None and rec.get("actorGuid") == actor
                              and rec.get("class") == detail.PLAYER_STATE), None)
    lost = sum(d["x"] is None for d in match["deaths"])
    if lost:
        match["warnings"].append(f"no map position for {lost} of {len(match['deaths'])} deaths")
    return match


def captured_by(telemetry):
    """The team that took the other's base, or None. A zone's points are the other team's progress on it, and
    100 ends the match: in all 13 matches with a capture and a result in the game's log, the capturing team won.
    A zone without a team is team 0's: the game never sends a value that is still the default."""
    for zone in ((telemetry or {}).get("objectives") or {}).get("capture") or ():
        if max((n for _, n in zone.get("points") or ()), default=0) >= 100:
            return 1 - (zone.get("team") or 0)
    return None


def peek_match_id(path):
    """The match a replay belongs to, from its first part only (well under a second),
    or None if that can't be read."""
    decoder = _decoder()
    try:
        with _fast(decoder):
            _, state, _ = decoder.decode(str(path), max_chunks=1)
    except Exception:  # anything unreadable is simply decoded in full later
        return None
    return state.match_meta.get("matchDetailsId")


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
            "damage_taken": None,
            "shells": [],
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
