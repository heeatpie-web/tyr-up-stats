"""Remembers the slow dashboard answers until your data changes.

Moving between pages used to redo the same sums every time (the builds pages alone took
seconds). An answer is kept as finished JSON bytes, under a key made of the request and
`signature()`: counts and totals of the tables the answers are built from, the settings
that change them, today's date (the "last 7 days" and "today" views move at midnight) and
the age of the community file. The importer is another process, so the key is read from
the database itself instead of being bumped in memory; the importer's own bookkeeping
(`last_check`, `activity`) is left out, so it doesn't empty the cache every few seconds.
Anything that changes your data here (a POST) also starts a new generation.
The answers in WARM are also written to `answers.json.gz` beside the database, so a restart
with the same data and the same app version doesn't work them all out again.
"""
import gzip
import hashlib
import json
import os
import sys
import threading
import time
from collections import OrderedDict
from datetime import date
from pathlib import Path

# Paths whose answers are worth keeping: the ones that take more than a moment to work out,
# plus the page lists they sit beside. The status, health and settings answers are never kept.
CACHED = frozenset({
    "/api/overview", "/api/cockpit", "/api/my-builds", "/api/replay-builds", "/api/build-bests", "/api/builds",
    "/api/briefing", "/api/tips", "/api/session", "/api/highlights", "/api/insights", "/api/cross", "/api/activations",
    "/api/shots-analytics", "/api/armor", "/api/damage", "/api/ability-impact", "/api/casting", "/api/heat-maps", "/api/death-summary",
    "/api/heat-results", "/api/deaths", "/api/positions", "/api/team-map", "/api/match-compare", "/api/map-elevation",
})
# What to work out ahead, in the order pages are most often opened, so the first visit after a
# new match is fast too. Each is a path with no query: the page's own first request.
WARM = ("/api/overview", "/api/cockpit", "/api/my-builds", "/api/replay-builds", "/api/build-bests",
        "/api/insights", "/api/session", "/api/cross", "/api/activations", "/api/shots-analytics", "/api/armor", "/api/damage", "/api/ability-impact", "/api/casting")
MOST = 96  # answers kept; the oldest is dropped first

_SIGNATURE = (
    "SELECT"
    " (SELECT COUNT(*) || '/' || COALESCE(MAX(rowid), 0) || '/' || COUNT(winning_team) || '/' || COALESCE(SUM(winning_team), 0)"
    "  || '/' || COALESCE(SUM(duration_s), 0) FROM matches),"
    " (SELECT COUNT(*) || '/' || COALESCE(MAX(imported_at), '') || '/' || COALESCE(SUM(extractor_version), 0) || '/' || COUNT(error) FROM replays),"
    " (SELECT COUNT(*) || '/' || COUNT(result) || '/' || COALESCE(SUM(result = 'win'), 0) || '/' || COALESCE(SUM(duration_s), 0) FROM log_matches),"
    " (SELECT COUNT(*) || '/' || COALESCE(SUM(damage), 0) || '/' || COALESCE(SUM(kills), 0) || '/' || COALESCE(SUM(result = 'win'), 0) FROM battles),"
    " (SELECT COUNT(*) || '/' || COALESCE(SUM(xp), 0) || '/' || COALESCE(SUM(left_early), 0) || '/' || COUNT(xp_result) || '/'"
    "  || COALESCE(SUM(xp_result = 'win'), 0) || '/' || COALESCE(SUM(conflict), 0) FROM match_xp),"
    " (SELECT COUNT(*) || '/' || COALESCE(MAX(id), 0) FROM builds),"
    " (SELECT COUNT(*) || '/' || COALESCE(MAX(id), 0) FROM build_use),"
    " (SELECT COUNT(*) FROM hud_reads), (SELECT COUNT(*) FROM accounts), (SELECT COUNT(*) FROM deaths),"
    " (SELECT COUNT(*) FROM match_players), (SELECT COUNT(*) FROM match_extra),"
    # Only the settings that change what an answer says; the importer's bookkeeping is left out.
    " (SELECT COALESCE(group_concat(key || '=' || COALESCE(value, ''), '|'), '') FROM"
    "  (SELECT key, value FROM settings WHERE key IN ('me', 'min_games', 'community') ORDER BY key))")


def signature(db, data_dir=None, generation=0, today=None):
    """A short code that changes when the data behind the answers does."""
    parts = [str(v) for v in db.execute(_SIGNATURE).fetchone()]
    parts += [str(generation), (today or date.today()).isoformat()]
    if data_dir is not None:
        try:
            parts.append(str((Path(data_dir) / "community").stat().st_mtime_ns))
        except OSError:
            parts.append("-")
        for folder in ("coach", "coach/matches"):   # new notes show while the app is open
            try:
                parts.append(str((Path(data_dir) / folder).stat().st_mtime_ns))
            except OSError:
                parts.append("-")
    return hashlib.sha1("|".join(parts).encode()).hexdigest()[:12]


def code_version():
    """Changes when the code that works out the answers may have: the app's version, and run from source also its newest file."""
    from . import __version__
    if getattr(sys, "frozen", False):
        return __version__
    return f"{__version__}/{max(p.stat().st_mtime_ns for p in Path(__file__).parent.glob('*.py'))}"


class Answers:
    """A small least-recently-used store of finished answers. Two requests for the same
    thing at once work it out once: the second waits for the first."""

    def __init__(self, most=MOST, file=None):
        self.file = file   # where the slow answers are kept between runs, or None
        self.most, self.items, self.busy = most, OrderedDict(), {}
        self.generation, self.version = 0, None
        self.lock = threading.Lock()
        self.wanted = 0.0   # when a page last asked for or got one of these

    def in_use(self, calm=2.0):
        """Somebody is waiting for a page, or was a moment ago: a page asks for its slow parts one by one."""
        return bool(self.busy) or time.monotonic() - self.wanted < calm

    def changed(self):
        """Something was changed through the app: forget everything."""
        with self.lock:
            self.generation += 1
            self.version = None   # an answer still being worked out is for the data before the change
            self.items.clear()
            if self.file:
                try:
                    self.file.unlink(missing_ok=True)
                except OSError:   # left behind it could be read as still right: `save` replaces it soon
                    pass

    def save(self, version, signed):
        """Write the answers for the data `version` to `file`. `signed` is the same data's signature
        with generation 0, as the next run will work it out."""
        with self.lock:
            if not self.file or version != self.version:
                return False
            # Only a page's own first request. The overview is quick and changes by itself.
            kept = {path: body.decode() for (path, query, _), (_, body) in self.items.items() if path in WARM and path != "/api/overview" and not query}
            part = self.file.with_suffix(".part")
            try:
                part.write_bytes(gzip.compress(json.dumps({"code": code_version(), "data": signed, "answers": kept}).encode(), compresslevel=3))
                os.replace(part, self.file)
            except OSError as error:   # a full or read-only disk: the next start is only slower
                print(f"answers not kept: {error}", file=sys.stderr, flush=True)
                return False
            return True

    def load(self, version):
        """Take back what the last run kept, if it is for this data and this code."""
        try:
            kept = json.loads(gzip.decompress(self.file.read_bytes()))
            if kept["code"] != code_version() or kept["data"] != version:
                return False
            items = {(path, (), None): (200, body.encode()) for path, body in kept["answers"].items()}
        except (OSError, EOFError, ValueError, KeyError, TypeError, AttributeError):   # none yet, or a damaged file
            return False
        with self.lock:
            self.version = version
            self.items.update(items)
        return True

    def fetch(self, version, key, make):
        """The (status, body) for `key` under the data `version`, from `make()` the first
        time. A new version drops everything kept. Only answers that worked (200) are kept."""
        with self.lock:
            if version != self.version:
                self.version = version
                self.items.clear()
            if key in self.items:
                self.items.move_to_end(key)
                return self.items[key]
            wait = self.busy.setdefault(key, threading.Lock())
        with wait:
            with self.lock:
                if key in self.items:
                    self.items.move_to_end(key)
                    return self.items[key]
            found = make()
            with self.lock:
                if found[0] == 200 and version == self.version:
                    self.items[key] = found
                    while len(self.items) > self.most:
                        self.items.popitem(last=False)
                self.busy.pop(key, None)
            return found


def query_key(path, query):
    """The request as a hashable key: path and its query values, in a fixed order."""
    return (path, tuple(sorted((k, tuple(v)) for k, v in query.items())))


def keep_warm(work, every=3.0, calm=2, busy=lambda: False, filled=lambda version: None):
    """Work out the answers in WARM in the background whenever the data has changed and
    then stayed the same for `calm` checks in a row (an import in progress would otherwise
    keep this busy). `work(path)` asks for one answer; it should also see `signature` as
    changed, so use the same key as a real request. It gives way while `busy()` (somebody is
    waiting for a page), and stops once the data changes: with many replays to read, answers for
    data that is already old would only slow the pages down. `filled(version)` runs once all are there. Returns the thread."""
    def fill(now):
        """True when every answer was worked out for the data `now`."""
        for path in WARM:
            while busy():
                time.sleep(min(every, 0.25))
            if work(None) != now:
                return False
            work(path)
        return True

    def loop():
        done = same = None
        seen = 0
        while True:
            try:
                now = work(None)  # the current signature
                seen = seen + 1 if now == same else 1
                same = now
                if now != done and seen >= calm:
                    if fill(now):
                        done = now
                        filled(now)
                    else:
                        seen = 0
            except Exception as error:  # a failed warm-up is only a slower first visit
                print(f"warm-up: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            time.sleep(every)
    thread = threading.Thread(target=loop, daemon=True, name="warm-answers")
    thread.start()
    return thread


def data_dir_of(db):
    """The folder holding the database file, or None for one in memory."""
    file = db.execute("PRAGMA database_list").fetchone()["file"]
    return Path(file).parent if file else None

