"""Local dashboard: a small read-only web server on this PC, plus its window."""
import gzip
import json
import math
import re
import secrets
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from datetime import datetime, timedelta, timezone
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from . import coach, history
from . import __version__, abilities, analytics, armormodel, backup, battles_ocr, briefing, buildcode, builds, cache, casting, coaching, cockpit, community, deepdive, gamedata, guest, highlights, importer, insights, narrative, nextmatch, shots, tanks, tips
from .store import Store

WEB = Path(__file__).resolve().parent / "web"
FILES = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
         "/style.css": ("style.css", "text/css"), "/notices.txt": ("notices.txt", "text/plain; charset=utf-8")}
PORT = 47610
PICTURES, PICTURE = ("maps", "lobby"), re.compile(r"[a-z][a-z-]*\.webp")

# Where each minimap picture sits in the game world: width in world units, and the
# picture position (0 to 1) of the world's origin. All measured in the game: healing,
# energy and ammo zones have exact positions in replays and icons on the minimap, and
# so does your own tank. Every point fits within about 1 of the minimap's 276 pixels.
MAP_FIT = {
    "Core": {"image": "core", "size": 70367, "x": 0.4950, "y": 0.4979},
    "Divide": {"image": "divide", "size": 90100, "x": -0.5254, "y": 1.4775},
    # Expanse came out after the others and there is no in-game picture of its minimap
    # yet. Tanks can drive over rocks but mostly go around them, so it was fitted by
    # keeping 7,400 route points from 4 matches off its rocks (0.3% land on rock);
    # tested the same way, Wind Valley and Divide came out within 1% of their known fit.
    # Its healing zones then sit either side of the picture's middle, as on other maps.
    # Approximate until checked against a screenshot of the in-game minimap.
    "Expanse": {"image": "expanse", "size": 99629, "x": 0.5641, "y": 0.1222, "approx": True},
    # Fields and Ravine were measured again from every recorded route (80,000 and 138,000 points): the fit that
    # keeps tanks off the rocks, the same from either half of the data (Fields 5.5% -> 2.2% on rock, Ravine 10.9% -> 4.5%).
    "Fields": {"image": "fields", "size": 87526, "x": 0.4992, "y": 0.0003},
    "Ravine": {"image": "ravine", "size": 102173, "x": 0.5616, "y": 0.1392},
    "Scorch": {"image": "scorch", "size": 79732, "x": 0.3999, "y": 0.5565},
    "Wind Valley": {"image": "wind-valley", "size": 100635, "x": 0.5601, "y": 0.1262},
}

THEMES = ("slate", "midnight", "ember", "contrast", "paper")
SETTINGS = {"theme": "slate", "min_games": analytics.MIN_SUGGEST, "pause_while_playing": "0", "check_every": "10",
            "sound": "chime", "volume": "60", "community": "1"}
HOME_PORT = 47853
SOUNDS = ("chime", "soft", "off")
MAX_BODY = 200_000
WEB_PART = re.compile(r"/((?:[a-z0-9-]+/)?[a-z0-9-]+\.(js|css))")


def _safe_int(value, fallback, low=None, high=None):
    try:
        num = int(value) if value not in (None, "") else int(fallback)
    except (TypeError, ValueError):
        return int(fallback)
    if low is not None and num < low:
        return int(fallback)
    if high is not None and num > high:
        return int(fallback)
    return num


def settings(store):
    found = {key: store.setting(key) for key in SETTINGS}
    return {"theme": found["theme"] if found["theme"] in THEMES else SETTINGS["theme"],
            "min_games": _safe_int(found["min_games"], SETTINGS["min_games"], 1, 1000),
            "pause_while_playing": found["pause_while_playing"] == "1",
            "check_every": _safe_int(found["check_every"], SETTINGS["check_every"], 1, 3600),
            "sound": found["sound"] if found["sound"] in SOUNDS else SETTINGS["sound"],
            "volume": _safe_int(found["volume"], SETTINGS["volume"], 0, 100),
            "community": found["community"] != "0"}


def whats_new(store):
    """The version whose news was last seen, "" for somebody who used the app before it kept count, or None when there is
    nothing to tell: it's this version, or the app is new here."""
    seen = store.setting("seen_version")
    if seen == __version__:
        return None
    return seen or ("" if store.db.execute("SELECT 1 FROM matches LIMIT 1").fetchone() else None)


def answer(store, path, query, saved=None):
    """Data for one API path, or None if there is no such thing."""
    me, first = store.me(), lambda key: (query.get(key) or [""])[0]
    if path == "/api/overview":
        days = first("days")
        return {**analytics.overview(store.db, me, int(days) if days.isdigit() else None, first("tank"), first("map")),
                "me": me, "name": store.name_of(me) if me else None,
                "replay_count": importer.replay_count_setting(saved), "last_check": store.setting("last_check")}
    if path == "/api/builds":
        return analytics.builds(store.db, first("tank"), settings(store)["min_games"])
    if path == "/api/deaths":
        return {**analytics.death_map(store.db, me, first("map"), MAP_FIT.get(first("map")), first("tank"), first("result") or None), "fit": MAP_FIT.get(first("map"))}
    if path == "/api/positions":
        fit = MAP_FIT.get(first("map"))
        return {**analytics.positions(store.db, me, first("map"), first("tank"), fit), "fit": fit}
    if path == "/api/team-map":
        return {**analytics.team_map(store.db, me, first("map"), first("tank"), result=first("result") or None), "fit": MAP_FIT.get(first("map"))}
    if path == "/api/match":
        found = analytics.match(store.db, me, first("id"))
        if not found:
            return guest_match(store, me, first("id"))
        fit = MAP_FIT.get(found["map"])
        if fit:  # name places the way the in-game minimap does
            for item in found["review"]["fights"] + found["review"]["hits"]:
                item["square"] = analytics.square(item["x"], item["y"], fit) if item["x"] is not None else None
        row = store.db.execute("SELECT tank, main_talent FROM match_players WHERE match_id = ? AND steam_id = ?", (found["match_id"], me)).fetchone()
        codename = row["tank"] if row else None
        breakdown = briefing.match_squares(found, fit)
        exact = coaching.thirds(found)
        if breakdown and exact:
            breakdown["thirds"] = exact  # the replay's running totals, not the per-hit guess
        tank_tips = tips.for_tank(codename)
        out = {**found, "fit": fit, "breakdown": breakdown,
               "tips": tank_tips, "tips_source": tips.SOURCE}
        try:
            out["shot_analysis"] = shots.summarize_match(out)
        except Exception as error:
            print(f"shots({found['match_id']}): {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            out["shot_analysis"] = None
        try:
            out["ability_impact"] = abilities.summarize_match(out)
        except Exception as error:
            print(f"abilities({found['match_id']}): {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            out["ability_impact"] = None
        out["casting"] = my_casting(out, row, fit)
        if found.get("review"):
            found["review"]["thirds_scaled"] = bool(exact)
            found["review"]["advice"] = coaching.advice(store.db, me, out, fit)
        try:
            out["narrative"] = narrative.build(out, tank_tips)
        except Exception as error:  # the written summary is an extra; never let it break the match page
            print(f"narrative({found['match_id']}): {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            out["narrative"] = None
        return out
    if path == "/api/briefing":
        found = briefing.map_briefing(store.db, me, first("map"), MAP_FIT.get(first("map")), first("tank") or None)
        found["build"] = briefing.build_pick(store, me, first("map"), found["tank"]) if found["tank"] else None
        if found["build"]:
            found["lines"].append(f"Build: {found['build']['name']}, the {found['build']['why']}.")
        return found
    if path == "/api/session":  # a day's sittings, and one of them in full
        number = first("session")
        return briefing.day_sessions(store.db, me, MAP_FIT, first("day") or None, int(number) if number.isdigit() else None) if me else None
    if path == "/api/highlights":  # your best moments of one sitting, for the summary and the reel
        number = first("session")
        return highlights.of_day(store.db, me, first("day"), int(number) if number.isdigit() else 0) if me else None
    if path == "/api/last-session":  # a sitting that just ended and hasn't been shown yet
        return {"session": highlights.finished(store, me) if me else None}
    if path == "/api/status":
        return status(store, me, saved)
    if path == "/api/meta-local":
        return analytics.local_meta(store.db, first("version"))
    if path == "/api/cockpit":
        days = first("days")
        return cockpit.cockpit(store.db, me, int(days) if days.isdigit() else None, first("tank"), first("map")) if me else None
    if path == "/api/drill":
        if first("kind") not in ("tank", "map", "teammate", "enemy"):
            return None
        return cockpit.drill(store.db, me, first("kind"), first("key")) if me else None
    if path == "/api/heat-maps":
        return coaching.heat_maps(store.db, me, first("tank"), first("result") or None)
    if path == "/api/death-summary":
        return coaching.death_summary(store.db, me, first("tank"), first("result") or None)
    if path == "/api/progress":
        return cockpit.progress(store.db)
    if path == "/api/community":
        found = community.load(Path(store.db.execute("PRAGMA database_list").fetchone()["file"]).parent)
        return {**found, "on": settings(store)["community"]}
    if path == "/api/community-baselines":
        # Your per-tank averages next to TyrStats' totals for the same tank (no other players' data).
        found = community.load(Path(store.db.execute("PRAGMA database_list").fetchone()["file"]).parent)
        partial = {r[0] for r in store.db.execute("SELECT m.match_id FROM matches m LEFT JOIN battles b USING (match_id)"
                                                  " WHERE m.status = 'no_scoreboard' AND b.damage IS NULL")}
        mine = [{**g, "partial": g["match_id"] in partial} for g in analytics.my_games(store.db, me)] if me else []
        return {**community.baselines(found, mine), "on": settings(store)["community"]}
    if path == "/api/health":
        return health(store, saved)
    if path == "/api/insights":
        return insights.everything(store.db, me) if me else None
    if path == "/api/cross":  # every tank in your replays: winners against losers, and you
        return {**insights.cross_match(store.db, me), "tips": tips.dynamic(store.db, me), "tips_source": tips.DYNAMIC_SOURCE} if me else None
    if path == "/api/position-history":  # your team's places in won and lost games like this one
        return history.positions(store.db, me, first("match")) if me else None
    if path == "/api/match-compare":
        row = store.db.execute("SELECT p.tank, m.map FROM matches m JOIN match_players p ON p.match_id = m.match_id AND p.steam_id = ?"
                               " WHERE m.match_id = ?", (me, first("id"))).fetchone() if me else None
        if not row:
            return None
        return {"compare": coaching.match_compare(store.db, me, first("id")), "tips": tips.dynamic(store.db, me, row["tank"], row["map"]),
                "tips_source": tips.DYNAMIC_SOURCE}
    if path == "/api/tips":  # tips from your replays for one tank, on one map when it has enough data
        return {"tips": tips.dynamic(store.db, me, first("tank") or None, first("map") or None) if me else [], "tips_source": tips.DYNAMIC_SOURCE}
    if path == "/api/my-builds":
        return analytics.my_builds(store, me)
    if path == "/api/replay-builds":
        return analytics.replay_builds(store, me)
    if path == "/api/activations":
        return analytics.activations(store.db, me)
    if path == "/api/shots-analytics":
        return shots.cross_summary(store.db, me)
    if path == "/api/armor-model":
        return armormodel.deployed(first("tank")) if first("form") == "deployed" else armormodel.model(first("tank"))
    if path == "/api/tank-silhouettes":
        return armormodel.silhouettes()
    if path == "/api/armor":
        days = first("days")
        return shots.armor_summary(store.db, me, int(days) if days.isdigit() else None, first("match") or None, first("result") or None, first("map") or None)
    if path == "/api/damage":
        days = first("days")
        return deepdive.damage(store, me, int(days) if days.isdigit() else None, first("tank") or None, first("map") or None) if me else None
    if path == "/api/coach-match":  # notes for one match
        return (coach.for_match(me, data_dir_of(store), first("id")) if me else None) or {"notes": []}
    if path == "/api/coach":  # notes written from your own numbers, when you asked for some
        return coach.latest(store.db, me, data_dir_of(store)) if me else None
    if path == "/api/next-tip":
        found = nextmatch.tip(store.db, me) if me else None
        return {"tip": found if found and store.setting("seen_tip") != found["match_id"] else None}
    if path == "/api/casting":
        return casting.across(store.db, me)
    if path == "/api/ability-impact":
        return abilities.cross_summary(store.db, me)
    if path == "/api/map-elevation":
        return analytics.map_elevation(store.db, first("map"))
    if path == "/api/guest-matches":
        return guest.matches(data_dir_of(store), me) if data_dir_of(store) else []
    if path == "/api/compositions":
        return analytics.compositions(store.db, me, community=settings(store)["community"])
    if path == "/api/build-bests":
        days = first("days")
        return analytics.build_bests(store, me, int(days) if days.isdigit() else None, first("tank") or None, first("map") or None)
    if path == "/api/heat-results":
        return analytics.heat_result_counts(store.db, me, first("map"), first("tank"))
    if path == "/api/catalog":
        return gamedata.catalog()
    if path == "/api/settings":
        return {**settings(store), "me": me, "people": store.people(), "version": __version__, "whats_new": whats_new(store),
                "game_data": gamedata.catalog()["changelist"]}
    return None


def coach_facts(store, match_id):
    """One match's facts for the coach: the same analysis the match page shows."""
    me = store.me()
    found = answer(store, "/api/match", {"id": [match_id]})
    return coach.match_facts(found, coaching.match_compare(store.db, me, match_id), analytics.all_games(store.db, me)) if found else []


def data_dir_of(store):
    db_file = store.db.execute("PRAGMA database_list").fetchone()["file"]
    return Path(db_file).parent if db_file else None


def guest_match(store, me, match_id):
    """A match from somebody else's replay, told from the side of whoever recorded it (or
    you, if you played in it). Nothing that compares it with your own play is included."""
    data_dir = data_dir_of(store)
    if not data_dir or not guest.exists(data_dir):
        return None
    theirs = guest.open_store(data_dir)
    try:
        steam_id, name = guest.viewpoint(theirs.db, me, match_id)
        found = analytics.match(theirs.db, steam_id, match_id)
        if not found:
            return None
        fit = MAP_FIT.get(found["map"])
        if fit:
            for item in found["review"]["fights"] + found["review"]["hits"]:
                item["square"] = analytics.square(item["x"], item["y"], fit) if item["x"] is not None else None
        out = {**found, "fit": fit, "breakdown": None, "tips": [], "tips_source": None, "narrative": None,
               "guest": {"player": name, "you": bool(me) and steam_id == me}}
        row = theirs.db.execute("SELECT tank, main_talent FROM match_players WHERE match_id = ? AND steam_id = ?", (match_id, steam_id)).fetchone()
        out["casting"] = my_casting(out, row, fit)
        out["review"]["advice"] = []
        for key, work in (("shot_analysis", shots.summarize_match), ("ability_impact", abilities.summarize_match)):
            try:
                out[key] = work(out)
            except Exception as error:
                print(f"{key}({match_id}): {type(error).__name__}: {error}", file=sys.stderr, flush=True)
                out[key] = None
        return out
    finally:
        theirs.close()


def my_casting(found, row, fit):
    """casting.of_player, and bubbles for a Helio, for the player the match is shown for; an extra, so it never breaks the page."""
    name = next((p["name"] for p in found["players"] if p["me"]), None)
    try:
        out = casting.of_player(found, name, row["tank"], row["main_talent"]) if name and row else None
        if out and row["tank"] == "Slow":
            out["bubbles"] = casting.bubbles(found, name, out, row["main_talent"])
            for c in out["bubbles"]["chances"] if fit else ():
                c["square"] = analytics.square(c["x"], c["y"], fit)
        return out
    except Exception as error:
        print(f"casting({found['match_id']}): {type(error).__name__}: {error}", file=sys.stderr, flush=True)
        return None


def _clean_ocr_lines(lines):
    return [{"text": l["text"][:120], **{k: float(l[k]) for k in ("x", "y", "w", "h")}} for l in lines
            if isinstance(l, dict) and isinstance(l.get("text"), str)
            and all(isinstance(l.get(k), (int, float)) and not isinstance(l.get(k), bool) and math.isfinite(l.get(k))
                    for k in ("x", "y", "w", "h"))]


def act(store, path, body):
    """Change something. Raises ValueError with a message that is safe to show."""
    me = store.me()
    if path == "/api/settings":
        if body.get("seen_version") == __version__:
            store.set_setting("seen_version", __version__)
        if isinstance(body.get("seen_session"), str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d", body["seen_session"]):
            store.set_setting("seen_session", body["seen_session"])
        if isinstance(body.get("seen_tip"), str) and store.db.execute("SELECT 1 FROM matches WHERE match_id = ?", (body["seen_tip"],)).fetchone():
            store.set_setting("seen_tip", body["seen_tip"])
        if body.get("theme") in THEMES:
            store.set_setting("theme", body["theme"])
        if type(body.get("min_games")) is int and 1 <= body["min_games"] <= 100:
            store.set_setting("min_games", str(body["min_games"]))
        if type(body.get("pause_while_playing")) is bool:
            store.set_setting("pause_while_playing", "1" if body["pause_while_playing"] else "0")
        if body.get("check_every") in (10, 30, 60, 120):
            store.set_setting("check_every", str(body["check_every"]))
        if body.get("sound") in SOUNDS:
            store.set_setting("sound", body["sound"])
        if type(body.get("volume")) is int and 0 <= body["volume"] <= 100:
            store.set_setting("volume", str(body["volume"]))
        if type(body.get("community")) is bool:
            store.set_setting("community", "1" if body["community"] else "0")
        return settings(store)
    if path == "/api/me":
        if body.get("steam_id") not in {p["steam_id"] for p in store.people()}:
            raise ValueError("That player isn't in your matches.")
        store.set_setting("me", body["steam_id"])
        return {"me": body["steam_id"]}
    if path == "/api/builds/add":
        text, source = str(body.get("text", "")), str(body.get("source", ""))
        added, repeated, errors = builds.add(store, text, source)
        if source == "Exported from Tyr" and me and not errors:
            # Exporting a build in Tyr means it's the one on your tank now.
            for code in buildcode.find_codes(text)[:1]:
                row = store.db.execute("SELECT id FROM builds WHERE code=?", (code,)).fetchone()
                if row and me:   # before the first match there is no player to mark it for
                    builds.use(store, me, row["id"])
        return {"added": added, "repeated": repeated, "errors": errors}
    if path == "/api/builds/make":
        try:
            code = builds.make_code(body["tank"], str(body["name"]), body["components"], body["ammo"], body["points"])
        except (KeyError, TypeError, AttributeError):
            raise ValueError("That build is incomplete.") from None
        builds.add(store, code, "Made in Tyr Up Stats")
        return {"code": code}
    if path == "/api/builds/use":
        builds.use(store, me, body.get("id"))
        return {}
    if path == "/api/builds/stop":
        builds.stop(store, me, str(body.get("tank", "")))
        return {}
    if path == "/api/builds/remove":
        builds.remove(store, body.get("id"))
        return {}
    if path == "/api/hud":
        builds.save_hud_read(store, body.get("at"), body.get("slots"))
        return {}
    if path == "/api/battles-ocr":
        # Text the desktop app read off Tyr's Battles page; see battles_ocr.py.
        lines, width = body.get("lines"), body.get("width")
        if not isinstance(lines, list) or len(lines) > 500 or not isinstance(width, int) or isinstance(width, bool) or not 200 <= width <= 10000:
            raise ValueError("Bad OCR lines.")
        clean = _clean_ocr_lines(lines)
        at = body.get("at")
        when = (datetime.fromtimestamp(at / 1000)
                if isinstance(at, (int, float)) and not isinstance(at, bool) and math.isfinite(at) and 0 < at < 4_102_444_800_000
                else None)
        me = store.me()
        if not me:
            return {"rows": 0, "saved": 0}
        rows = battles_ocr.parse(clean, width)
        return {"rows": len(rows), "saved": battles_ocr.save(store, me, rows, when)}
    if path == "/api/scoreboard-ocr":
        # Text of a past match's scoreboard, opened from the Battles page; the log named
        # the match (see save_scoreboard in battles_ocr.py).
        lines, match_id = body.get("lines"), body.get("match_id")
        if not isinstance(lines, list) or len(lines) > 500 or not isinstance(match_id, str):
            raise ValueError("Bad OCR lines.")
        clean = _clean_ocr_lines(lines)
        me = store.me()
        db_file = store.db.execute("PRAGMA database_list").fetchone()["file"]
        keep = Path(db_file).parent / "ocr" / "scoreboards" if db_file else None
        return {"result": battles_ocr.save_scoreboard(store, me, match_id, clean, keep) if me else None}
    if path == "/api/refresh":
        # The watcher is another process: it sees this setting within a couple of seconds
        # and starts a pass early (see wait() in __main__.py), clearing it when done.
        store.set_setting("refresh_requested", repr(time.time()))
        db_file = store.db.execute("PRAGMA database_list").fetchone()["file"]
        community_started = bool(db_file) and settings(store)["community"] and refresh_community(Path(db_file).parent)
        return {"requested": True, "community": community_started}
    if path == "/api/guest-remove":
        if not guest.remove(data_dir_of(store), str(body.get("match_id", ""))):
            raise ValueError("That match isn't in the list any more.")
        return {}
    if path == "/api/backup":
        db_file = store.db.execute("PRAGMA database_list").fetchone()["file"]
        if not db_file:
            raise ValueError("Can't back up an in-memory database.")
        return backup.create_backup(db_file) or {}
    return None


COMMUNITY_FORCE_EVERY = 10 * 60  # seconds; the refresh button re-pulls community data at most this often
_community_lock, _community_forced = threading.Lock(), {"at": 0.0, "running": False}


def refresh_community(data_dir, now=None, start=None):
    """Re-fetch community data in the background for the refresh button, ignoring each
    source's usual interval but at most once per COMMUNITY_FORCE_EVERY however often it's
    clicked. Returns whether a fetch was started."""
    now = time.time() if now is None else now
    with _community_lock:
        if _community_forced["running"] or 0 <= now - _community_forced["at"] < COMMUNITY_FORCE_EVERY:
            return False
        _community_forced.update(at=now, running=True)

    def work():
        try:
            if community.refresh(data_dir, force=True).get("busy"):
                with _community_lock:
                    _community_forced["at"] = 0.0  # the background loop was mid-fetch; don't use up the cooldown
        except Exception as error:  # never let this stop the app
            print(f"community: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
        finally:
            with _community_lock:
                _community_forced["running"] = False
    (start or (lambda job: threading.Thread(target=job, daemon=True).start()))(work)
    return True


STALE_ACTIVITY = 15 * 60  # seconds; reading one replay never takes this long, so the watcher stopped


def status(store, me, saved=None):
    """What the importer is doing, for the sidebar. Besides the watcher's own `activity`:
    `waiting`, archived copies not read yet (what a paused pass is holding back), and
    `found`, replays Tyr wrote since the last check that the next pass will pick up, with
    when that pass is due. Activity left behind by a watcher that stopped is dropped."""
    activity = store.setting("activity")
    try:
        activity = json.loads(activity) if activity else None
    except ValueError:
        activity = None
    if not isinstance(activity, dict) or not activity.get("text"):
        activity = None
    now = datetime.now()
    if activity and not activity.get("paused") and activity.get("since"):
        try:
            if (now - datetime.fromisoformat(activity["since"])).total_seconds() > STALE_ACTIVITY:
                activity = None
        except (TypeError, ValueError):
            pass
    db_file = store.db.execute("PRAGMA database_list").fetchone()["file"]
    waiting, found, last_check = 0, 0, store.setting("last_check")
    if db_file:
        archive_dir = Path(db_file).parent / "replays"
        try:
            copies = {p.stem for p in archive_dir.glob("*.replay")} if archive_dir.exists() else set()
        except OSError:
            copies = set()
        if copies:
            read = {r[0] for r in store.db.execute("SELECT sha256 FROM replays")}
            waiting = len(copies - read)
    try:
        checked = datetime.fromisoformat(last_check) if last_check else None
    except ValueError:
        checked = None
    try:
        since = checked.timestamp() if checked else None
        demos = Path(saved or importer.saved_dir()) / "Demos"
        if since is not None and demos.exists():
            # Settled files only (as the importer waits for), so one still being written isn't counted.
            # Tyr also writes a short stub when a match starts; the pill says "checking", not "adding".
            settled = time.time() - importer.SETTLE_SECONDS
            for f in demos.glob("*.replay"):
                try:
                    if since < f.stat().st_mtime <= settled:
                        found += 1
                except OSError:
                    continue
    except (OSError, ValueError, KeyError):
        found = 0
    every = store.setting("check_every")
    every = int(every) if every and every.isdigit() else int(SETTINGS["check_every"])
    return {"activity": activity, "last_check": last_check, "check_every": every, "waiting": waiting, "found": found,
            "next_check": (checked + timedelta(seconds=every)).isoformat(timespec="seconds") if checked else None,
            "refresh_pending": bool(store.setting("refresh_requested")), "community_refreshing": _community_forced["running"],
            "matches": store.db.execute("SELECT COUNT(*) FROM matches").fetchone()[0], "latest": latest(store, me)}


def latest(store, me):
    """Your newest real match, for the match-end sound and notice."""
    if not me:
        return None
    row = store.db.execute(
        "SELECT m.match_id, m.map, m.duration_s, p.tank, p.kills, p.damage, w.winner = p.team AS won"
        " FROM matches m JOIN match_players p USING (match_id) JOIN match_winner w USING (match_id)"
        f" WHERE p.steam_id = ? AND {analytics.REAL_MATCH} ORDER BY m.started_at DESC LIMIT 1", (me,)).fetchone()
    return {**dict(row), "tank": tanks.display_name(row["tank"]), "won": None if row["won"] is None else bool(row["won"])} if row else None


def health(store, saved=None):
    """Whether importing works: what Tyr's folder holds, what was copied and read,
    and what failed. Error texts come from this app, never from Tyr's log."""
    saved = Path(saved) if saved else importer.saved_dir()
    demos = saved / "Demos"
    db_file = store.db.execute("PRAGMA database_list").fetchone()["file"]
    archive_dir = Path(db_file).parent / "replays" if db_file else None
    copies = {p.stem for p in archive_dir.glob("*.replay")} if archive_dir and archive_dir.exists() else set()
    rows = store.db.execute("SELECT sha256, match_id, error, imported_at FROM replays").fetchall()
    read = {r["sha256"] for r in rows}
    in_game = []
    if demos.exists():
        for p in demos.glob("*.replay"):
            try:
                in_game.append((p.stat().st_mtime, p))
            except OSError:
                continue
        in_game.sort(key=lambda pair: pair[0])
    one = lambda sql: store.db.execute(sql).fetchone()[0]
    return {"tyr_folder": demos.exists(), "in_game_folder": len(in_game),
            "newest_in_game": datetime.fromtimestamp(in_game[-1][0], timezone.utc).isoformat() if in_game else None,
            "copied": len(copies), "waiting": len(copies - read),
            "read": sum(1 for r in rows if r["match_id"]), "no_match": sum(1 for r in rows if not r["match_id"] and not r["error"]),
            "failed": [{"sha": r["sha256"][:12], "error": r["error"], "at": r["imported_at"].replace(" ", "T") + "Z"} for r in rows if r["error"]][:10],
            "missing_copy": len(read - copies), "log_matches": one("SELECT COUNT(*) FROM log_matches"),
            "log_only": one("SELECT COUNT(*) FROM log_matches l WHERE NOT EXISTS (SELECT 1 FROM matches m WHERE m.match_id = l.match_id)"),
            # Of your last 20 matches in Tyr's log, how many left no replay: replay saving may be off.
            "recent_without_replay": one("SELECT COUNT(*) FROM (SELECT match_id FROM log_matches ORDER BY started_at DESC LIMIT 20) l"
                                         " WHERE NOT EXISTS (SELECT 1 FROM matches m WHERE m.match_id = l.match_id)"),
            "recent": min(20, one("SELECT COUNT(*) FROM log_matches")),
            # The days those were played, newest first, so the warning can name them.
            "missing_days": [r[0] for r in store.db.execute(
                "SELECT substr(started_at, 1, 10) AS day FROM (SELECT match_id, started_at FROM log_matches ORDER BY started_at DESC LIMIT 20) l"
                " WHERE NOT EXISTS (SELECT 1 FROM matches m WHERE m.match_id = l.match_id) GROUP BY day ORDER BY day DESC")],
            "newest_replay": store.db.execute("SELECT MAX(started_at) FROM matches WHERE replay_sha256 IS NOT NULL").fetchone()[0],
            # Is replay saving working now? Your newest logged match has a replay. None with no match logged yet.
            "latest_has_replay": None if not one("SELECT COUNT(*) FROM log_matches") else bool(one("SELECT COUNT(*) FROM (SELECT match_id FROM log_matches ORDER BY started_at DESC LIMIT 1) l"
                                          " WHERE EXISTS (SELECT 1 FROM matches m WHERE m.match_id = l.match_id)")),
            "replay_count": importer.replay_count_setting(saved),
            "last_check": store.setting("last_check"),
            "backups": backup.summary(db_file) if db_file else None}


def _render(work, store, label):
    """(status, JSON bytes) for one request's work."""
    try:
        data, status = work(store), 200
        if data is None:
            status = 404
    except ValueError as error:
        data, status = {"error": str(error)}, 400
    except Exception as error:
        print(f"{label}: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
        data, status = {"error": "Something went wrong reading your data."}, 500
    return status, json.dumps(data, separators=(",", ":"), allow_nan=False).encode()


def _refuse(message):
    raise ValueError(message)


def data_version(store, answers):
    """A short code that changes when anything the answers are built from does (cache.py)."""
    return cache.signature(store.db, cache.data_dir_of(store.db), answers.generation)


def cached_get(answers, store, path, query, saved=None):
    """(status, JSON bytes, data version) for a GET. The slow answers (cache.CACHED) are
    worked out once and kept until the data changes; the version also goes to the page, so
    it can drop what it kept at the same moment."""
    version = data_version(store, answers)
    make = lambda: _render(lambda s: answer(s, path, query, saved), store, path)
    if path not in cache.CACHED:
        return (*make(), version)
    # The overview carries when the importer last looked, which changes every few seconds.
    key = (*cache.query_key(path, query), store.setting("last_check") if path == "/api/overview" else None)
    return (*answers.fetch(version, key, make), version)


def start_warming(server, db_path, saved=None):
    """Work out the slow pages' answers in the background after a start or an import, so the
    first visit to each is as quick as the next one."""
    def work(path):
        store = Store(db_path, init=False)
        try:
            if path is None:
                return data_version(store, server.answers)
            cached_get(server.answers, store, path, {}, saved)
        finally:
            store.close()

    def keep(version):
        store = Store(db_path, init=False)
        try:
            signed = cache.signature(store.db, cache.data_dir_of(store.db), 0)
            if data_version(store, server.answers) == version:   # else a match came in meanwhile, and `signed` is for that
                server.answers.save(version, signed)
        finally:
            store.close()
    return cache.keep_warm(work, busy=server.answers.in_use, filled=keep)


def take_back(server, db_path):
    """Before the first request: the slow answers the last run kept, when nothing has changed since."""
    store = Store(db_path, init=False)
    try:
        return server.answers.load(data_version(store, server.answers))
    finally:
        store.close()


def make_server(db_path, port=PORT, saved=None, token=None):
    """token: when given, /api/ answers only requests carrying it (the app's cookie or the
    X-Tyr-Token header), so other programs on this PC can't read or change your data."""
    # Run schema setup, WAL mode and stub cleanup once at startup instead of on every request.
    Store(db_path).close()
    answers = cache.Answers(file=Path(db_path).parent / "answers.json.gz")
    opened = guest.Jobs(Path(db_path).parent)

    class Handler(BaseHTTPRequestHandler):
        timeout = 15  # a client that stops sending can't hold a thread for ever

        def local(self):
            # Other websites must not be able to read this through the browser.
            return self.headers.get("Host") in (f"127.0.0.1:{self.server.server_port}",
                                                f"localhost:{self.server.server_port}")

        def allowed(self):
            if not token:
                return True
            cookies = SimpleCookie()
            try:
                cookies.load(self.headers.get("Cookie") or "")
            except Exception:
                return False
            given = self.headers.get("X-Tyr-Token") or (cookies["tyr_token"].value if "tyr_token" in cookies else "")
            return secrets.compare_digest(given.encode(), token.encode())

        def do_GET(self):
            if not self.local():
                return self.reply(403, b"", "text/plain")
            url = urlsplit(self.path)
            if url.path == "/" and token and secrets.compare_digest(parse_qs(url.query).get("token", [""])[0].encode(), token.encode()):
                # Browser mode opens /?token=...: keep it as a cookie and drop it from the address.
                self.send_response(303)
                self.send_header("Set-Cookie", f"tyr_token={token}; HttpOnly; SameSite=Strict; Path=/")
                self.send_header("Location", "/")
                self.send_header("Content-Length", "0")
                return self.end_headers()
            if url.path.startswith("/api/") and not self.allowed():
                return self.reply(403, b"", "text/plain")
            if url.path in FILES:
                name, kind = FILES[url.path]
                return self.reply(200, (WEB / name).read_bytes(), kind)
            if (part := WEB_PART.fullmatch(url.path)) and (WEB / part[1]).is_file():
                # The page's own modules and styles: plain names only, inside web/.
                return self.reply(200, (WEB / part[1]).read_bytes(), "text/javascript" if part[2] == "js" else "text/css")
            if url.path.startswith("/img/") and url.path.count("/") == 3:
                kind, name = url.path[5:].split("/")
                if kind in PICTURES:
                    # Made for this app: finer maps and small copies of the loading screens. Not every copy of the app has them: then nothing, not an error.
                    path = next((p for p in (WEB / kind / name, Path(db_path).parent / f"{kind}-hd" / name) if p.is_file()), None) if PICTURE.fullmatch(name) else None
                    return self.reply(200, path.read_bytes(), "image/webp", "max-age=86400") if path else self.reply(204, b"", "text/plain")
                path = gamedata.image(kind, name.removesuffix(".png"))
                return self.reply(200, path.read_bytes(), "image/png", "max-age=86400") if path else self.reply(404, b"", "text/plain")
            query = parse_qs(url.query)
            if url.path == "/api/guest-replay":
                return self.run(lambda store: opened.state((query.get("id") or [""])[0]))
            self.run(lambda store: answer(store, url.path, query, saved), get=(url.path, query) if url.path.startswith("/api/") else None)

        def do_POST(self):
            # A page on another site can't add this header without our permission.
            if not self.local() or self.headers.get("X-Tyr-Up-Stats") != "1" or not self.allowed():
                return self.reply(403, b"", "text/plain")
            try:
                size = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                return self.reply(400, b"", "text/plain")
            replay = urlsplit(self.path).path == "/api/guest-replay"
            if size < 0 or size > (guest.MAX_REPLAY if replay else MAX_BODY):
                self.close_connection = True  # the body is never read
                return self.reply(413, b"", "text/plain")
            if replay:  # the file's own bytes, not JSON
                start = self.rfile.read(min(size, 4096))
                if not guest.looks_like_replay(start):
                    self.close_connection = True
                    return self.run(lambda store: _refuse(guest.NOT_A_REPLAY))
                data = start + self.rfile.read(size - len(start))
                if len(data) != size:
                    return self.reply(400, b"", "text/plain")
                return self.run(lambda store: opened.add(data))
            try:
                body = json.loads(self.rfile.read(size) or b"{}")
            except ValueError:
                body = None
            if not isinstance(body, dict):
                return self.reply(400, b"", "text/plain")
            self.run(lambda store: act(store, urlsplit(self.path).path, body), post=True)

        def run(self, work, get=None, post=False):
            """get: (path, query) of an API read, answered from the kept answers when it can be."""
            store = Store(db_path, init=False)
            version = None
            try:
                if get:
                    slow = get[0] in cache.CACHED
                    if slow:
                        answers.wanted = time.monotonic()
                    status, body, version = cached_get(answers, store, get[0], get[1], saved)
                    if slow:
                        answers.wanted = time.monotonic()
                else:
                    status, body = _render(work, store, self.path)
                    if post and status < 400 and urlsplit(self.path).path not in ("/api/refresh", "/api/backup"):
                        answers.changed()  # whatever was changed here, nothing kept is still right
            finally:
                store.close()
            self.reply(status, body, "application/json", version=version)

        def reply(self, status, body, kind, cache="no-store", version=None):
            compressed = False
            if len(body) >= 1024 and not kind.startswith("image/") and "gzip" in (self.headers.get("Accept-Encoding") or ""):
                body = gzip.compress(body, compresslevel=5)
                compressed = True
            self.send_response(status)
            self.send_header("Content-Type", kind if kind.startswith("image/") else f"{kind}; charset=utf-8")
            if compressed:
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Vary", "Accept-Encoding")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache)
            if version:
                self.send_header("X-Data-Version", version)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none';"
                             " base-uri 'none'; form-action 'none'; object-src 'none'")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    class _Server(ThreadingHTTPServer):
        # Round 4 loads local icons eagerly; Windows resets connections past the default backlog of 5.
        request_queue_size = 64
        daemon_threads = True
        # On Windows, reusing an address would let two copies of the app answer on one port.
        allow_reuse_address = os.name != "nt"

        def server_bind(self):
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            super().server_bind()

    server = _Server(("127.0.0.1", port), Handler)
    server.answers = answers
    return server


def start_watcher(data_dir, saved):
    """Importing runs in its own low-priority process, so decoding never slows
    the dashboard or the game. It stops when our end of its stdin closes, even
    if we crash."""
    command = [sys.executable] if getattr(sys, "frozen", False) else [sys.executable, "-m", "tyr_tracker"]
    return subprocess.Popen(
        [*command, "--data", str(data_dir), "--saved", str(saved), "watch", "--tied"],
        cwd=None if getattr(sys, "frozen", False) else Path(__file__).resolve().parent.parent,
        stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0))


def keep_community_fresh(db_path):
    """Public community data (TyrStats win rates and builds, Steam news and player
    count), fetched in the background while the app runs; each source keeps its own
    interval, so this mostly finds nothing due. Off when the setting says so."""
    def loop():
        while True:
            try:
                store = Store(db_path)
                try:
                    on = settings(store)["community"]
                finally:
                    store.close()
                if on:
                    community.refresh(Path(db_path).parent)
            except Exception as error:  # never let this stop the app
                print(f"community: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            time.sleep(10 * 60)
    threading.Thread(target=loop, daemon=True).start()


def exit_with_parent():
    """Quit as soon as the program that started us goes away."""
    def wait():
        sys.stdin.buffer.read()
        os._exit(0)
    threading.Thread(target=wait, daemon=True).start()


def usual_server(db_path, port, saved, token):
    """A server on `port`, or with none asked for on the same one every time: the page's own settings (what the
    replay shows, its speed) belong to its address, so another port forgets them. Any free one when it's taken."""
    if port:
        return make_server(db_path, port, saved, token)
    for wait in (0, 0.2, 0.4):   # the last copy may still be letting go of it
        time.sleep(wait)
        try:
            return make_server(db_path, HOME_PORT, saved, token)
        except OSError:
            pass
    return make_server(db_path, 0, saved, token)


def serve(data_dir, saved, port=0, watch=True):
    """For the desktop app: print the address as one JSON line, then serve."""
    token = secrets.token_urlsafe(32)
    server = usual_server(data_dir / "tyr.db", port, saved, token)
    try:
        take_back(server, data_dir / "tyr.db")
    except Exception as error:   # only a slower start
        print(f"kept answers: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
    watcher = start_watcher(data_dir, saved) if watch else None  # kept so its stdin stays open
    print(json.dumps({"port": server.server_port, "token": token, "watching": watcher is not None}), flush=True)
    keep_community_fresh(data_dir / "tyr.db")
    start_warming(server, data_dir / "tyr.db", saved)
    server.serve_forever()


def find_edge():
    roots = [os.environ.get(k, "") for k in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA")]
    paths = [Path(r) / "Microsoft/Edge/Application/msedge.exe" for r in roots if r]
    return next((str(p) for p in paths if p.exists()), shutil.which("msedge"))


def run(data_dir, saved, window=True, watch=True):
    """Without the desktop app: serve until the browser window closes."""
    token = secrets.token_urlsafe(32)
    server = make_server(data_dir / "tyr.db", saved=saved, token=token)
    url = f"http://127.0.0.1:{server.server_port}/?token={token}"
    watcher = start_watcher(data_dir, saved) if watch else None
    keep_community_fresh(data_dir / "tyr.db")
    start_warming(server, data_dir / "tyr.db", saved)
    try:
        edge = find_edge() if window else None
        if edge:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            subprocess.run([edge, f"--app={url}", f"--user-data-dir={(data_dir / 'window').resolve()}",
                            "--no-first-run", "--window-size=1440,960"])
        else:
            print(f"Dashboard: http://127.0.0.1:{server.server_port}/  (opening it in your browser; Ctrl+C to stop)", flush=True)
            if window:
                webbrowser.open(url)
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if watcher:
            watcher.terminate()
