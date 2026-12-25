"""Remembers the slow dashboard answers until your data changes.

Moving between pages used to redo the same sums every time (the builds pages alone took
seconds). An answer is kept as finished JSON bytes, under a key made of the request and
`signature()`: counts and totals of the tables the answers are built from, the settings
that change them, today's date (the "last 7 days" and "today" views move at midnight) and
the age of the community file. The importer is another process, so the key is read from
the database itself instead of being bumped in memory; the importer's own bookkeeping
(`last_check`, `activity`) is left out, so it doesn't empty the cache every few seconds.
Anything that changes your data here (a POST) also starts a new generation.
"""
import hashlib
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


class Answers:
    """A small least-recently-used store of finished answers. Two requests for the same
    thing at once work it out once: the second waits for the first."""

    def __init__(self, most=MOST):
        self.most, self.items, self.busy = most, OrderedDict(), {}
        self.generation, self.version = 0, None
        self.lock = threading.Lock()

    def changed(self):
        """Something was changed through the app: forget everything."""
        with self.lock:
            self.generation += 1
            self.items.clear()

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


def keep_warm(work, every=3.0, calm=2, busy=lambda: False):
    """Work out the answers in WARM in the background whenever the data has changed and
    then stayed the same for `calm` checks in a row (an import in progress would otherwise
    keep this busy). `work(path)` asks for one answer; it should also see `signature` as
    changed, so use the same key as a real request. It gives way while `busy()` (somebody is
    waiting for a page), and stops once the data changes: with many replays to read, answers for
    data that is already old would only slow the pages down. Returns the thread."""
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

