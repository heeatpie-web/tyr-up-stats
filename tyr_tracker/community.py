"""Public community data: TyrStats win rates, popular builds and map sides, plus
Steam news and the number of players online.

Everything is fetched from a fixed list of URLs, at most once per interval, and kept
in `<data folder>/community/`. A failed fetch keeps what was cached before and records
a short error. Nothing about other players is stored: only totals and rates.

TyrStats pages are Next.js pages. Their data sits in `self.__next_f.push([1,"..."])`
script chunks; joined together they form the "flight" text, and the parts we need
are JSON objects inside it. They are read with json, never evaluated.

A full TyrStats refresh makes 13 requests with a 2 second pause between them, so it
takes about half a minute. Call `refresh` from a background thread.
"""
import html
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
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

HOUR = 3600
INTERVALS = {"tyrstats": 24 * HOUR, "news": 6 * HOUR, "players": 20 * 60}
FILES = {"tyrstats": "tyrstats.json", "news": "news.json", "players": "players.json"}
TIMEOUT = 15
MAX_BYTES = 3 * 1024 * 1024
PAUSE = 2.0          # seconds between TyrStats requests
TOP_BUILDS = 3       # most popular builds kept per tank
NEWS_TEXT = 20000    # characters of plain text kept per news item
USER_AGENT = f"TyrUpStats/{__version__} (personal stats app)"
_BUSY = threading.Lock()  # one refresh at a time, so two callers never both fetch


class BadData(ValueError):
    """A page or reply didn't hold what we expected. The message is safe to show."""


# ---------------------------------------------------------------- fetching

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuse every redirect, so a request can only ever reach a URL in URLS."""

    def redirect_request(self, *args, **kwargs):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def get(url, open_url=None):
    """The body of one allowed HTTPS URL, as bytes. Raises BadData if the URL isn't
    on the list or the reply is larger than MAX_BYTES."""
    if url not in URLS or not url.startswith("https://"):
        raise BadData("That address isn't on the community data list.")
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
    return isinstance(value, (int, float)) and not isinstance(value, bool)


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
    for found in objects_at(flight(page), '{"state":'):
        if not isinstance(found, dict):
            continue
        if found.get("state") != "ok":
            raise BadData("TyrStats map data timed out.")
        maps = (found.get("result") or {}).get("maps")
        if isinstance(maps, list) and all(isinstance(m, dict) and isinstance(m.get("mapId"), int)
                                          and isinstance(m.get("rows"), list) for m in maps):
            return maps
    raise BadData("TyrStats maps page had no side results.")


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
    """TyrStats rows in our names. Tanks that don't map are skipped with a warning."""
    out = []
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
                    "avg_kills": pick("avgDestroyed")})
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


def _refresh_tyrstats(old, now, fetch, pause):
    """Fetch every TyrStats page. Each part falls back to its cached copy on error."""
    new = {**old, "attempted_at": now, "errors": [], "warnings": []}
    errors, warnings, lookup = new["errors"], new["warnings"], tank_lookup()

    def page(url, first=False):
        if not first:
            pause(PAUSE)
        return capped(fetch(url)).decode("utf-8", "replace")

    try:
        overall = page(VEHICLES, first=True)
        rows, calibrations = parse_vehicles(overall), parse_calibrations(overall)
    except Exception as error:  # any failure: keep the old cache, don't try the other pages
        errors.append(f"Tank win rates: {_error_text(error)}")
        return new, "failed"
    names = map_names(calibrations)
    new.update(overall=tidy_rates(rows, lookup, None, warnings), maps=tidy_calibrations(calibrations, names))
    by_map, fetched = dict(old.get("by_map") or {}), {**(old.get("fetched") or {}), "overall": now}
    for map_id, url in VEHICLES_ON.items():
        try:
            on_map = names[map_id]
            by_map[on_map] = tidy_rates(parse_vehicles(page(url)), lookup, on_map, warnings)
            fetched[f"map {map_id}"] = now
        except Exception as error:
            errors.append(f"Win rates on {names.get(map_id) or map_id}: {_error_text(error)}")
    for key, url, parse in (("builds", BUILDS, lambda p: tidy_builds(parse_builds(p), warnings)),
                            ("sides", MAPS, lambda p: tidy_sides(parse_sides(p), names))):
        try:
            new[key] = parse(page(url))
            fetched[key] = now
        except Exception as error:
            errors.append(f"{key.title()}: {_error_text(error)}")
    new.update(by_map=by_map, fetched=fetched, fetched_at=now)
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
    apart. Returns, per source, "fetched", "partial", "failed" or "skipped", plus errors,
    or {"busy": True} when another refresh is already running."""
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
        if not force and not due(old, kind, now):
            summary[kind] = "skipped"
            continue
        if kind == "tyrstats":
            new, summary[kind] = _refresh_tyrstats(old, now, fetch, pause)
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
    return {
        "source": SOURCE,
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
