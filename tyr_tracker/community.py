"""Public community data: TyrStats win rates, popular builds and map sides, plus
Steam news and the number of players online.

Everything is fetched from a fixed list of URLs, at most once per interval, and kept
in `<data folder>/community/`. A failed fetch keeps what was cached before and records
a short error. Nothing about other players is stored: only totals and rates.

TyrStats pages are Next.js pages. Their data sits in `self.__next_f.push([1,"..."])`
script chunks; joined together they form the "flight" text, and the parts we need
are JSON objects inside it. They are read with json, never evaluated.

A TyrStats refresh makes at most 6 requests, 2 seconds apart: the four main pages
(tank win rates on all updates and on TyrStats' newest update, builds, map sides) once
a day, and the per-map win rate pages two at a time, stalest first, each once a day.
Even a forced refresh never asks a source again within 5 minutes. TyrStats'
robots.txt (checked 2026-12-18) allows every page used here; ROBOTS_DISALLOW lists what
it disallows, and no URL here starts with one of those. Call `refresh` from a
background thread.
"""
import html
import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import quote
from datetime import datetime, timezone
from pathlib import Path

from . import __version__, builds, buildcode, gamedata, tanks

SOURCE = "TyrStats (community uploads)"
TYRSTATS = "https://tyrstats.com"
STEAM_APP = 2445260

# TyrStats map ids. 8 is Sandbox and 12 is not a real map, so neither is fetched.
MAP_IDS = {1: "Fields", 2: "Scorch", 3: "WindValley", 4: "Dunes", 5: "Divide", 6: "Ravine",
           7: "Expanse", 9: "Ruins", 10: "Core", 11: "Glade"}

VEHICLES = TYRSTATS + "/vehicles"
VEHICLES_ON = {map_id: f"{VEHICLES}?maps={map_id}" for map_id in MAP_IDS}
BUILDS = TYRSTATS + "/builds"
MAPS = TYRSTATS + "/maps"
NEWS = (f"https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid={STEAM_APP}"
        "&count=10&maxlength=0&format=json")
PLAYERS = f"https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid={STEAM_APP}"
# The only addresses this module will ever request.
URLS = frozenset([VEHICLES, *VEHICLES_ON.values(), BUILDS, MAPS, NEWS, PLAYERS])

# The /vehicles page filtered to one game update. TyrStats lists its updates as tags like
# "++Tyr+release-CL-43444"; the number is the same game version our replays record.
VERSION_TAG = re.compile(r"\+\+Tyr\+release-CL-(\d{4,7})")
VERSION_URL = re.compile(r"https://tyrstats\.com/vehicles\?versions=%2B%2BTyr%2Brelease-CL-\d{4,7}")
# What TyrStats' robots.txt disallows (checked 2026-12-18). Never request these.
ROBOTS_DISALLOW = ("/auth", "/upload", "/admin", "/profile", "/api/steam", "/timeline", "/3d/analysis",
                   "/match-performances?")
# TyrStats' default filter, which every page here uses: these modes, every map.
MODES = "Ranked Solo, Ranked Team and Standard matches"

HOUR = 3600
MIN_GAP = 5 * 60     # a forced refresh never asks Steam again sooner than this
# TyrStats is run by one community, and every copy of this app asks it separately. So the refresh button can
# hurry it twice a day at most, map pages are weekly, and it is left alone when it says it is busy: about 6 requests a day per copy.
TYRSTATS_GAP = 12 * HOUR
MAP_EVERY = 7 * 24 * HOUR
REFUSED = (403, 429, 503)      # answers that mean: stop asking
LONGEST_HOLD = 7 * 24 * HOUR
MAP_PAGES = 2        # per-map win rate pages per refresh, stalest first
MAP_GAP = 2 * HOUR   # between refreshes that only fetch per-map pages
INTERVALS = {"tyrstats": 24 * HOUR, "news": 6 * HOUR, "players": HOUR}
FILES = {"tyrstats": "tyrstats.json", "news": "news.json", "players": "players.json"}
TIMEOUT = 15
MAX_BYTES = 3 * 1024 * 1024
PAUSE = 2.0          # seconds between TyrStats requests
TOP_BUILDS = 3       # most popular builds kept per tank
NEWS_TEXT = 20000    # characters of plain text kept per news item
USER_AGENT = f"TyrUpStats/{__version__} (personal stats app)"
OFFLINE = "TYR_UP_STATS_OFFLINE"  # set to 1 (as the end-to-end test does) and nothing is fetched
_asked = {}  # when each source was last asked by this run, in case the cache folder can't be written
_BUSY = threading.Lock()  # one refresh at a time, so two callers never both fetch


class BadData(ValueError):
    """A page or reply didn't hold what we expected. The message is safe to show."""


# ---------------------------------------------------------------- fetching

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuse every redirect, so a request can only ever reach a URL in URLS."""

    def redirect_request(self, *args, **kwargs):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def version_url(tag):
    """The /vehicles address for one TyrStats update tag. Raises BadData for anything
    that isn't exactly such a tag."""
    if not isinstance(tag, str) or not VERSION_TAG.fullmatch(tag):
        raise BadData("TyrStats listed a game update in an unexpected form.")
    return f"{VEHICLES}?versions={quote(tag, safe='')}"


def allowed(url):
    """Whether this module may request `url`: one of URLS, or a single-update tank page."""
    return isinstance(url, str) and (url in URLS or bool(VERSION_URL.fullmatch(url)))


def get(url, open_url=None):
    """The body of one allowed HTTPS URL, as bytes. Raises BadData if the URL isn't
    on the list or the reply is larger than MAX_BYTES."""
    if not allowed(url) or not url.startswith("https://"):
        raise BadData("That address isn't on the community data list.")
    if os.environ.get(OFFLINE) == "1":
        raise BadData("Community fetching is switched off for this run.")
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept-Encoding": "identity"})
    with (open_url or _OPENER.open)(request, timeout=TIMEOUT) as reply:
        return capped(reply.read(MAX_BYTES + 1))


def capped(body):
    """The body if it is within the size cap, else BadData."""
    if len(body) > MAX_BYTES:
        raise BadData("The reply was larger than 3 MB.")
    return body


def _error_text(error):
    """One short line for an error, without a traceback."""
    if isinstance(error, urllib.error.HTTPError):
        return f"HTTP {error.code}"
    if isinstance(error, urllib.error.URLError):
        return f"Network error: {error.reason}"[:200]
    if isinstance(error, (TimeoutError, OSError)):
        return f"Network error: {error}"[:200]
    if isinstance(error, BadData):
        return str(error)[:200]
    return f"{type(error).__name__}: {error}"[:200]


# ---------------------------------------------------------------- reading pages

PUSH = re.compile(r'self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)')


def flight(page):
    """All of a Next.js page's flight text: the push chunks, JSON-unescaped and joined."""
    return "".join(json.loads(chunk) for chunk in PUSH.findall(page))


def objects_at(text, marker, skip=0):
    """Every JSON value that starts at an occurrence of `marker` (plus `skip` characters).
    Values that aren't valid JSON are passed over; nothing is evaluated."""
    decoder, at = json.JSONDecoder(), text.find(marker)
    while at >= 0:
        try:
            yield decoder.raw_decode(text, at + skip)[0]
        except ValueError:
            pass
        at = text.find(marker, at + 1)


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _count(value):
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _valid_vehicle_row(row):
    return (isinstance(row, dict) and isinstance(row.get("vehicleName"), str) and _count(row.get("games"))
            and _number(row.get("winrate")) and 0 <= row["winrate"] <= 1)


def parse_vehicles(page):
    """The win rate rows of a /vehicles page. Raises BadData if there are none."""
    for found in objects_at(flight(page), '{"data":'):
        data = found.get("data") if isinstance(found, dict) else None
        rows = data.get("rows") if isinstance(data, dict) else None
        if isinstance(rows, list) and rows and all(_valid_vehicle_row(r) for r in rows):
            return rows
    raise BadData("TyrStats tank page had no win rates.")


def parse_versions(page):
    """The game update tags TyrStats offers as a filter on its /vehicles page."""
    for found in objects_at(flight(page), '"versionOptions":', skip=len('"versionOptions":')):
        if isinstance(found, list):
            return [v for v in found if isinstance(v, str) and VERSION_TAG.fullmatch(v)]
    return []


def newest_version(tags):
    """(tag, version number) of the newest update in `tags`, by number; None when empty."""
    numbered = [(int(VERSION_TAG.fullmatch(t).group(1)), t) for t in tags]
    return (max(numbered)[1], max(numbered)[0]) if numbered else None


def _valid_calibration(item):
    cal = item.get("calibration") if isinstance(item, dict) else None
    return (isinstance(item.get("mapId"), int) and isinstance(item.get("name"), str) and isinstance(cal, dict)
            and all(_number(cal.get(k)) for k in ("centerX", "centerY", "worldSize")))


def parse_calibrations(page):
    """TyrStats' map list with each map's world calibration, from the /vehicles page."""
    for found in objects_at(flight(page), '"maps":[{"mapId"', skip=len('"maps":')):
        if isinstance(found, list) and found and all(_valid_calibration(m) for m in found):
            return found
    raise BadData("TyrStats tank page had no map list.")


def parse_builds(page):
    """The /builds page's data: tanks with their most popular build groups."""
    for found in objects_at(flight(page), '{"data":'):
        data = found.get("data") if isinstance(found, dict) else None
        listed = data.get("tanks") if isinstance(data, dict) else None
        if isinstance(listed, list) and listed and all(
                isinstance(t, dict) and isinstance(t.get("vehicle_tag"), str) and isinstance(t.get("groups"), list)
                for t in listed):
            return data
    raise BadData("TyrStats builds page had no builds.")


def parse_sides(page):
    """Per map side results from the /maps page. That part of the page is sometimes
    left out when TyrStats is slow; then this raises BadData."""
    saw_timeout = False
    for found in objects_at(flight(page), '{"state":'):
        if not isinstance(found, dict):
            continue
        if found.get("state") != "ok":
            saw_timeout = True
            continue
        maps = (found.get("result") or {}).get("maps")
        if isinstance(maps, list) and all(isinstance(m, dict) and isinstance(m.get("mapId"), int)
                                          and isinstance(m.get("rows"), list) for m in maps):
            return maps
    raise BadData("TyrStats map data timed out." if saw_timeout else "TyrStats maps page had no side results.")


# ---------------------------------------------------------------- our names

def our_map(name):
    """'WindValley' -> 'Wind Valley', the way extract.map_name names maps."""
    return re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", name.strip()) if isinstance(name, str) and name.strip() else None


def tank_lookup():
    """Lowercase name -> codename, from codenames, old display names and current
    official names. A name that could mean two tanks is left out."""
    seen = {}
    official = {code: info["name"] for code, info in gamedata.catalog()["tanks"].items()}
    for code in {*tanks.DISPLAY, *official}:
        for name in (code, tanks.DISPLAY.get(code), official.get(code)):
            if name:
                seen.setdefault(name.lower(), set()).add(code)
    return {name: codes.pop() for name, codes in seen.items() if len(codes) == 1}


def tank_codename(row, lookup):
    """Our codename for a TyrStats vehicle row, by its name, then by its picture's
    file name (which TyrStats names after the codename). None when neither fits."""
    found = lookup.get(row.get("vehicleName", "").strip().lower())
    if found:
        return found
    image = row.get("vehicleImageUrl")
    stem = image.rsplit("/", 1)[-1].rsplit(".", 1)[0].lower() if isinstance(image, str) else ""
    codes = {code.lower(): code for code in lookup.values()}
    return codes.get(stem)


def map_names(calibrations):
    """TyrStats map id -> our map name, from the fetched list, else the fixed table."""
    names = {map_id: our_map(name) for map_id, name in MAP_IDS.items()}
    for item in calibrations or []:
        if item["mapId"] in MAP_IDS:
            names[item["mapId"]] = our_map(item["name"])
    return names


def tidy_rates(rows, lookup, map_name, warnings):
    """TyrStats rows in our names. Tanks that don't map are skipped with a warning.
    `pick_share` is the tank's share of all tank-games in `rows` (16 per match)."""
    out, total = [], sum(row["games"] for row in rows)
    for row in rows:
        code = tank_codename(row, lookup)
        if not code:
            warnings.append(f"TyrStats tank {row['vehicleName'][:40]!r} doesn't match a known tank")
            continue
        pick = lambda key: row.get(key) if _number(row.get(key)) else None
        out.append({"tank": code, "name": row["vehicleName"][:40], "map": map_name, "games": row["games"],
                    "win_rate": row["winrate"], "avg_damage": pick("avgDamage"), "median_damage": pick("medianDamage"),
                    "avg_blocked": pick("avgBlocked"), "median_blocked": pick("medianBlocked"),
                    "avg_assist": pick("avgSpottingAssist"), "median_assist": pick("medianSpottingAssist"),
                    "avg_kills": pick("avgDestroyed"), "pick_share": row["games"] / total if total else None})
    return sorted(out, key=lambda r: -r["win_rate"])


def tidy_calibrations(calibrations, names):
    """The map list in our names, with TyrStats' world calibration for each map."""
    return [{"map": names.get(m["mapId"]) or our_map(m["name"]), "tyrstats_id": m["mapId"],
             "center_x": m["calibration"]["centerX"], "center_y": m["calibration"]["centerY"],
             "world_size": m["calibration"]["worldSize"]}
            for m in calibrations if m["mapId"] in MAP_IDS]


def tidy_sides(maps, names):
    """Upper and lower side win rates per map. A rate is None when no result is known."""
    out = []
    for item in maps:
        name = names.get(item["mapId"])
        if not name:
            continue
        sides = {}
        for row in item["rows"]:
            if (isinstance(row, dict) and row.get("metric") == "win" and row.get("category", "all") == "all"
                    and row.get("side") in ("upper", "lower") and _count(row.get("wins"))
                    and _count(row.get("knownOutcomes")) and row["wins"] <= row["knownOutcomes"]):
                sides[row["side"]] = (row["wins"], row["knownOutcomes"])
        entry = {"map": name, "tyrstats_id": item["mapId"]}
        for side in ("upper", "lower"):
            wins, known = sides.get(side, (None, None))
            entry.update({f"{side}_wins": wins, f"{side}_known": known,
                          f"{side}_rate": wins / known if known else None})
        out.append(entry)
    return out


def _last(tag):
    return tag.rsplit(".", 1)[-1] if isinstance(tag, str) else None


def build_code(tank, name, build, warnings):
    """A Tyr build code for one TyrStats build, or None when it can't be made exactly
    (an unknown part, or a talent tree from another game version)."""
    tree = gamedata.catalog()["trees"].get(tank)
    if not tree:
        return None
    if build.get("tree_version") != tree["version"]:
        warnings.append(f"A TyrStats {tank} build uses another talent tree version; no code made")
        return None
    try:
        points = {t["tag"].split("TalentTree.", 1)[-1]: t["points"] for t in build["talents"]}
        components = [_last(c) for c in build["components"] if c]
        return builds.make_code(tank, name, components, [_last(a) for a in build["ammo"]], points)
    except (buildcode.BadCode, KeyError, TypeError, ValueError, AttributeError):
        return None


def tidy_builds(data, warnings):
    """The most popular builds per tank, in our names, with a build code when possible."""
    out = []
    for item in data["tanks"]:
        tank = tanks.codename_from_tag(item["vehicle_tag"])
        if not tank or tank not in tanks.DISPLAY and tank not in gamedata.catalog()["tanks"]:
            warnings.append(f"TyrStats build tank {str(item['vehicle_tag'])[:60]!r} isn't a known tank")
            continue
        total = item.get("players") if _count(item.get("players")) else None
        groups = [g for g in item["groups"] if isinstance(g, dict) and isinstance(g.get("build"), dict)
                  and _count(g.get("players"))]
        groups.sort(key=lambda g: -g["players"])
        for rank, group in enumerate(groups[:TOP_BUILDS], 1):
            build = group["build"]
            if not (isinstance(build.get("components"), list) and isinstance(build.get("ammo"), list)
                    and isinstance(build.get("talents"), list)):
                continue
            name = f"TyrStats #{rank} {tanks.display_name(tank)}"[:40]
            talents = [{"key": t["tag"].split("TalentTree.", 1)[-1], "points": t["points"]} for t in build["talents"]
                       if isinstance(t, dict) and isinstance(t.get("tag"), str) and _count(t.get("points"))]
            out.append({"tank": tank, "rank": rank, "players": group["players"], "tank_players": total,
                        "share": group["players"] / total if total else None,
                        "components": [_last(c) for c in build["components"] if c],
                        "ammo": [_last(a) for a in build["ammo"] if a], "talents": talents,
                        "tree_version": build.get("tree_version") if isinstance(build.get("tree_version"), int) else None,
                        "code": build_code(tank, name, build, warnings),
                        "checked_at": group.get("checked_at") if isinstance(group.get("checked_at"), str) else None})
    if not out:
        raise BadData("TyrStats builds page had no builds for known tanks.")
    return {"tanks": out, "players": data.get("players") if _count(data.get("players")) else None,
            "checked_at": data.get("checked_at") if isinstance(data.get("checked_at"), str) else None}


# ---------------------------------------------------------------- Steam

BLOCK_END = re.compile(r"\[/?(p|h[1-6]|list|olist|tr|table|quote|code)\b[^\]]*\]|\[/\*\]", re.I)


def bbcode_text(text):
    """Steam's BBCode as plain text paragraphs. List items start with '• '. Pictures,
    videos and markup are dropped; link text is kept without its address."""
    text = re.sub(r"\[(img|previewyoutube|video)\b[^\]]*\].*?\[/\1\]", " ", text, flags=re.I | re.S)
    # A list item usually wraps its text in [p]; drop that so the bullet stays on its line.
    text = re.sub(r"\[\*\]\s*\[p\b[^\]]*\]", "[*]", text, flags=re.I)
    text = re.sub(r"\[\*\]", "\n• ", text)
    text = BLOCK_END.sub("\n", text)
    text = re.sub(r"\[/?[a-z][a-z0-9]*(?:[ =][^\]]*)?\]", "", text, flags=re.I)
    text = html.unescape(re.sub(r"<[^>]{0,500}>", "", text))
    lines = (" ".join(line.split()) for line in text.split("\n"))
    return [line for line in lines if line and line != "•"]


def parse_news(body):
    """Steam news items as plain text. Raises BadData if the reply isn't a news list."""
    try:
        items = json.loads(body)["appnews"]["newsitems"]
    except (ValueError, KeyError, TypeError):
        raise BadData("Steam news reply wasn't a news list.") from None
    if not isinstance(items, list):
        raise BadData("Steam news reply wasn't a news list.")
    out = []
    for item in items:
        if not (isinstance(item, dict) and isinstance(item.get("gid"), str) and item["gid"].isdigit()
                and isinstance(item.get("title"), str) and _count(item.get("date"))
                and isinstance(item.get("contents"), str)):
            continue
        paragraphs, kept = [], 0
        for line in bbcode_text(item["contents"]):
            if kept + len(line) > NEWS_TEXT:
                break
            paragraphs.append(line)
            kept += len(line)
        out.append({"gid": item["gid"], "title": " ".join(item["title"].split())[:200], "date": item["date"],
                    # Built from the id, so the link always goes to Steam's own news page.
                    "url": f"https://store.steampowered.com/news/app/{STEAM_APP}/view/{item['gid']}",
                    "paragraphs": paragraphs})
    return out


def parse_players(body):
    """The number of people playing right now."""
    try:
        reply = json.loads(body)["response"]
    except (ValueError, KeyError, TypeError):
        raise BadData("Steam player count reply wasn't understood.") from None
    if not isinstance(reply, dict) or reply.get("result") != 1 or not _count(reply.get("player_count")):
        raise BadData("Steam had no player count.")
    return reply["player_count"]


# ---------------------------------------------------------------- cache

def folder(data_dir):
    return Path(data_dir) / "community"


def read(data_dir, kind):
    """One cache file as a dict, or {} when it is missing or damaged."""
    try:
        found = json.loads((folder(data_dir) / FILES[kind]).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return found if isinstance(found, dict) else {}


def write(data_dir, kind, content):
    """Save one cache file in one step, so a crash never leaves half a file."""
    path = folder(data_dir) / FILES[kind]
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(content, ensure_ascii=False), encoding="utf-8")
    os.replace(temp, path)


def _iso(when):
    return datetime.fromtimestamp(when, timezone.utc).isoformat(timespec="seconds")


def due(cache, kind, now):
    """Whether a source should be fetched again: never tried, or its interval has
    passed since the last attempt (successful or not)."""
    tried = cache.get("attempted_at")
    return not _number(tried) or now - tried >= INTERVALS[kind] or now < tried


def _map_tried(old, map_id, now):
    tried = (old.get("map_tried") or {}).get(str(map_id))
    return tried if _number(tried) and tried <= now else None


def stale_maps(old, now, limit=MAP_PAGES):
    """TyrStats map ids whose win rate page is due (never tried, or tried a week ago or
    more), stalest first, at most `limit`."""
    def when(map_id):
        return _map_tried(old, map_id, now)
    due_ = [m for m in MAP_IDS if when(m) is None or now - when(m) >= MAP_EVERY]
    due_.sort(key=lambda m: (when(m) is not None, when(m) or 0, m))
    return due_[:limit]


def _recent(cache, now, gap=MIN_GAP):
    """Seconds until a forced refresh may ask this source again; 0 when it may now."""
    tried = cache.get("attempted_at")
    return gap - (now - tried) if _number(tried) and 0 <= now - tried < gap else 0


def _hold(error):
    """Seconds to leave a site alone after this error: a day, or longer if it says so. 0 for other errors."""
    if not isinstance(error, urllib.error.HTTPError) or error.code not in REFUSED:
        return 0
    asked = str((error.headers or {}).get("Retry-After") or "")
    return min(LONGEST_HOLD, max(INTERVALS["tyrstats"], int(asked) if asked.isdigit() else 0))


def tyrstats_plan(old, now, force):
    """What a TyrStats refresh fetches: "core" (the main pages, then stale map pages),
    "maps" (only stale map pages) or None. `force` here is already limited by MIN_GAP."""
    if _number(old.get("hold_until")) and now < old["hold_until"] <= now + LONGEST_HOLD:
        return None
    last = old.get("attempted_at")
    core_last = old.get("core_attempted_at", last)
    if force or not _number(core_last) or now - core_last >= INTERVALS["tyrstats"] or now < core_last:
        return "core"
    if stale_maps(old, now) and (not _number(last) or now - last >= MAP_GAP or now < last):
        return "maps"
    return None


def _refresh_tyrstats(old, now, fetch, pause, plan="core"):
    """Fetch the planned TyrStats pages. Each part falls back to its cached copy on error."""
    new = {**old, "attempted_at": now, "errors": [], "warnings": []}
    new.pop("hold_until", None)
    errors, warnings, lookup = new["errors"], new["warnings"], tank_lookup()
    asked = []

    def page(url):
        if new.get("hold_until"):
            raise BadData("Skipped: TyrStats asked for fewer requests.")
        if asked:
            pause(PAUSE)
        asked.append(url)
        try:
            return capped(fetch(url)).decode("utf-8", "replace")
        except urllib.error.HTTPError as error:
            if _hold(error):
                new["hold_until"] = now + _hold(error)
            raise

    fetched = {**(old.get("fetched") or {})}
    names = {map_id: our_map(name) for map_id, name in MAP_IDS.items()}
    names.update({m["tyrstats_id"]: m["map"] for m in old.get("maps") or []
                  if isinstance(m, dict) and m.get("tyrstats_id") in MAP_IDS and isinstance(m.get("map"), str)})
    if plan == "core":
        new["core_attempted_at"] = now
        try:
            overall = page(VEHICLES)
            rows, calibrations = parse_vehicles(overall), parse_calibrations(overall)
        except Exception as error:  # any failure: keep the old cache, don't try the other pages
            errors.append(f"Tank win rates: {_error_text(error)}")
            return new, "failed"
        names = map_names(calibrations)
        new.update(overall=tidy_rates(rows, lookup, None, warnings), maps=tidy_calibrations(calibrations, names))
        fetched["overall"] = now
        try:
            newest = newest_version(parse_versions(overall))
            if not newest:
                raise BadData("TyrStats tank page listed no game updates.")
            tag, number = newest
            new["current_update"] = {"version": number, "tag": tag,
                                     "rows": tidy_rates(parse_vehicles(page(version_url(tag))), lookup, None, warnings)}
            fetched["current_update"] = now
        except Exception as error:
            errors.append(f"Newest update win rates: {_error_text(error)}")
        for key, url, parse in (("builds", BUILDS, lambda p: tidy_builds(parse_builds(p), warnings)),
                                ("sides", MAPS, lambda p: tidy_sides(parse_sides(p), names))):
            try:
                new[key] = parse(page(url))
                fetched[key] = now
            except Exception as error:
                errors.append(f"{key.title()}: {_error_text(error)}")
    by_map, tried = dict(old.get("by_map") or {}), dict(old.get("map_tried") or {})
    for map_id in stale_maps(old, now):
        tried[str(map_id)] = now
        try:
            on_map = names[map_id]
            by_map[on_map] = tidy_rates(parse_vehicles(page(VEHICLES_ON[map_id])), lookup, on_map, warnings)
            fetched[f"map {map_id}"] = now
        except Exception as error:
            errors.append(f"Win rates on {names.get(map_id) or map_id}: {_error_text(error)}")
    any_ok = any(v == now for v in fetched.values())
    new.update(by_map=by_map, map_tried=tried, fetched=fetched, fetched_at=now if any_ok else old.get("fetched_at"))
    new["warnings"] = list(dict.fromkeys(warnings))
    return new, "partial" if errors else "fetched"


def _refresh_simple(kind, old, now, fetch):
    url, parse, key = {"news": (NEWS, parse_news, "items"), "players": (PLAYERS, parse_players, "count")}[kind]
    try:
        value = parse(capped(fetch(url)))
    except Exception as error:
        return {**old, "attempted_at": now, "error": _error_text(error)}, "failed"
    return {key: value, "attempted_at": now, "fetched_at": now, "error": None}, "fetched"


def refresh(data_dir, now=None, fetch=None, force=False, pause=None):
    """Fetch whatever is due and save it. `now` is in epoch seconds. `fetch(url) -> bytes`
    can be swapped out for tests; with the real one, TyrStats requests are spaced 2 s
    apart. `force` fetches every source again, except one asked less than MIN_GAP
    (5 minutes) ago: that is skipped and the summary has "limited": True and
    "retry_in" seconds. Returns, per source, "fetched", "partial", "failed" or
    "skipped", plus errors, or {"busy": True} when another refresh is already running."""
    if os.environ.get(OFFLINE) == "1":
        return {"offline": True, "errors": []}
    if not _BUSY.acquire(blocking=False):
        return {"busy": True, "errors": []}
    try:
        return _refresh(data_dir, now, fetch, force, pause)
    finally:
        _BUSY.release()


def _refresh(data_dir, now, fetch, force, pause):
    now = time.time() if now is None else now
    real = fetch is None
    fetch = fetch or get
    pause = pause or (time.sleep if real else (lambda seconds: None))
    summary = {"errors": []}
    for kind in ("players", "news", "tyrstats"):
        old = read(data_dir, kind)
        wait = _recent(old, now, TYRSTATS_GAP if kind == "tyrstats" else MIN_GAP) if force else 0
        if real and 0 <= now - _asked.get((str(data_dir), kind), -HOUR) < MIN_GAP:   # its last answer couldn't be saved: don't ask on every pass
            summary[kind] = "skipped"
            continue
        if wait and kind != "tyrstats":
            summary.update(limited=True, retry_in=max(summary.get("retry_in", 0), round(wait)))
        forced = force and not wait
        plan = tyrstats_plan(old, now, forced) if kind == "tyrstats" else None
        if (kind == "tyrstats" and not plan) or (kind != "tyrstats" and not forced and not due(old, kind, now)):
            summary[kind] = "skipped"
            continue
        if real:
            _asked[(str(data_dir), kind)] = now
        if kind == "tyrstats":
            new, summary[kind] = _refresh_tyrstats(old, now, fetch, pause, plan)
            summary["errors"] += new["errors"]
        else:
            new, summary[kind] = _refresh_simple(kind, old, now, fetch)
            if new.get("error"):
                summary["errors"].append(f"{kind.title()}: {new['error']}")
        try:
            write(data_dir, kind, new)
        except OSError as error:
            summary["errors"].append(f"Couldn't save {kind}: {error}"[:200])
    return summary


def load(data_dir):
    """What's cached, ready for the dashboard. Times are ISO strings in UTC, or None."""
    stats, news, players = read(data_dir, "tyrstats"), read(data_dir, "news"), read(data_dir, "players")
    when = lambda cache: _iso(cache["fetched_at"]) if _number(cache.get("fetched_at")) else None
    builds_ = stats.get("builds") or {}
    update = stats.get("current_update") if isinstance(stats.get("current_update"), dict) else None
    fetched = stats.get("fetched") or {}
    return {
        "source": SOURCE,
        "modes": MODES,
        "current_update": {"version": update.get("version"), "tag": update.get("tag"), "label": f"CL-{update.get('version')}",
                           "tanks": update.get("rows") or [],
                           "fetched_at": _iso(fetched["current_update"]) if _number(fetched.get("current_update")) else None}
        if update and isinstance(update.get("version"), int) else None,
        "tanks": {"overall": stats.get("overall") or [], "by_map": stats.get("by_map") or {}},
        "builds": builds_.get("tanks") or [],
        "builds_checked_at": builds_.get("checked_at"),
        "sides": stats.get("sides") or [],
        "maps": stats.get("maps") or [],
        "news": news.get("items") or [],
        "players": players.get("count"),
        "fetched_at": {"tyrstats": when(stats), "news": when(news), "players": when(players)},
        "errors": [*(stats.get("errors") or []), *([f"News: {news['error']}"] if news.get("error") else []),
                   *([f"Players: {players['error']}"] if players.get("error") else [])],
        "warnings": stats.get("warnings") or [],
    }


def tank_rates(cache, map_name=None):
    """Community win rate rows from `load()`, best first: overall, or on one map
    (our map name, e.g. 'Wind Valley'). An empty list when nothing is known."""
    rates = cache.get("tanks") or {}
    return list(rates.get("overall") or []) if map_name is None else list((rates.get("by_map") or {}).get(map_name) or [])


# ---------------------------------------------------------------- you vs the community

# (our key, TyrStats average key, TyrStats median key). Per match: TyrStats rows have no
# match length, so there is no honest community damage per minute.
STATS = (("damage", "avg_damage", "median_damage"), ("blocked", "avg_blocked", "median_blocked"),
         ("assist", "avg_assist", "median_assist"), ("kills", "avg_kills", None))
COMMUNITY_KEYS = ("games", "win_rate", "pick_share", "avg_damage", "median_damage", "avg_blocked", "median_blocked",
                  "avg_assist", "median_assist", "avg_kills")


def _median(values):
    values = sorted(values)
    if not values:
        return None
    mid = len(values) // 2
    return values[mid] if len(values) % 2 else (values[mid - 1] + values[mid]) / 2


def _yours(games_):
    """Averages over your games with final numbers: a game you left, or one marked
    `partial` (its replay stopped early and the Battles page wasn't read), has totals
    that stop early, so it counts for games and the win range but not the averages."""
    from .analytics import ranged  # here, so the community module loads without the analytics one
    full = [g for g in games_ if _number(g.get("damage")) and not g.get("left") and not g.get("partial")]
    out = {"games": len(games_), "n": len(full), **ranged([g.get("won") for g in games_])}
    for key, _, _ in STATS:
        values = [g[key] for g in full if _number(g.get(key))]
        out[key] = round(sum(values) / len(values), 1) if values else None
    out["median_damage"] = _median(g["damage"] for g in full)
    return out


def _theirs(row):
    return {key: row.get(key) for key in COMMUNITY_KEYS} if row else None


def _deltas(mine, theirs):
    """Your average minus the community's, and as a share of the community's."""
    if not mine or not theirs:
        return {}
    out = {}
    for key, average, _ in STATS:
        yours, base = mine.get(key), theirs.get(average)
        if _number(yours) and _number(base):
            out[key] = {"diff": round(yours - base, 1), "share": (yours - base) / base if base else None}
    return out


def baselines(cache, my_games):
    """Your per-tank averages (from `analytics.my_games`) next to TyrStats' community
    averages for the same tank: on every update (TyrStats doesn't say which), and on
    TyrStats' newest update compared with only your games on that update. Only totals
    are used on both sides; nothing about other players."""
    overall = {r["tank"]: r for r in tank_rates(cache)}
    update = cache.get("current_update") or {}
    on_update = {r["tank"]: r for r in update.get("tanks") or []}
    version = update.get("version")
    mine = {}
    for game in my_games or []:
        if game.get("tank"):
            mine.setdefault(game["tank"], []).append(game)
    rows = []
    for tank, played in mine.items():
        you, theirs = _yours(played), _theirs(overall.get(tank))
        recent = [g for g in played if version is not None and g.get("game_version") == version]
        you_update = _yours(recent) if recent else None
        theirs_update = _theirs(on_update.get(tank))
        rows.append({"tank": tank, "name": tanks.display_name(tank) or tank, "you": you, "community": theirs,
                     "delta": _deltas(you, theirs), "you_update": you_update, "community_update": theirs_update,
                     "delta_update": _deltas(you_update, theirs_update)})
    rows.sort(key=lambda r: (-r["you"]["games"], r["name"]))
    return {"tanks": rows, "source": SOURCE, "modes": MODES,
            "update": {k: update.get(k) for k in ("version", "tag", "label", "fetched_at")} if version is not None else None,
            "fetched_at": (cache.get("fetched_at") or {}).get("tyrstats")}
