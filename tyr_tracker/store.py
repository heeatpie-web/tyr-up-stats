"""SQLite storage. One row per replay file, match, and player in a match."""
import json
import sqlite3
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS replays (
  sha256 TEXT PRIMARY KEY, archive_path TEXT NOT NULL, match_id TEXT,
  extractor_version INTEGER, error TEXT,
  imported_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS matches (
  match_id TEXT PRIMARY KEY, replay_sha256 TEXT NOT NULL REFERENCES replays(sha256),
  started_at TEXT, duration_s REAL, game_version INTEGER, map TEXT, mode TEXT,
  winning_team INTEGER, status TEXT NOT NULL, warnings TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS match_players (
  match_id TEXT NOT NULL REFERENCES matches(match_id) ON DELETE CASCADE,
  name TEXT NOT NULL, steam_id TEXT, clan TEXT, team INTEGER, party_id TEXT,
  tank TEXT, main_talent TEXT, kills INTEGER, damage INTEGER, blocked INTEGER,
  assist INTEGER, PRIMARY KEY (match_id, name));
CREATE TABLE IF NOT EXISTS build_parts (
  match_id TEXT NOT NULL REFERENCES matches(match_id) ON DELETE CASCADE,
  name TEXT NOT NULL, kind TEXT NOT NULL, part TEXT NOT NULL,
  PRIMARY KEY (match_id, name, kind, part));
CREATE TABLE IF NOT EXISTS deaths (
  match_id TEXT NOT NULL REFERENCES matches(match_id) ON DELETE CASCADE,
  victim TEXT, killer TEXT, t REAL NOT NULL, x INTEGER, y INTEGER);
CREATE TABLE IF NOT EXISTS timelines (
  match_id TEXT NOT NULL REFERENCES matches(match_id) ON DELETE CASCADE,
  name TEXT NOT NULL, health TEXT NOT NULL, track TEXT NOT NULL,
  PRIMARY KEY (match_id, name));
CREATE VIEW IF NOT EXISTS match_winner AS
  -- The replay's winner, or else your result from the Battles page, the log, or last your XP.
  SELECT m.match_id, COALESCE(m.winning_team, (
    SELECT CASE COALESCE(b.result, l.result, x.xp_result) WHEN 'win' THEN y.team WHEN 'loss' THEN 1 - y.team END
    FROM match_players y LEFT JOIN battles b ON b.match_id = y.match_id AND b.steam_id = y.steam_id
    LEFT JOIN log_matches l ON l.match_id = y.match_id AND l.steam_id = y.steam_id
    LEFT JOIN match_xp x ON x.match_id = y.match_id AND x.steam_id = y.steam_id
    WHERE y.match_id = m.match_id AND y.team IS NOT NULL AND COALESCE(b.result, l.result, x.xp_result) IS NOT NULL LIMIT 1)) AS winner
  FROM matches m;
CREATE TABLE IF NOT EXISTS battles (
    match_id TEXT PRIMARY KEY, steam_id TEXT, result TEXT, damage INTEGER, assist INTEGER,
    blocked INTEGER, kills INTEGER, xp INTEGER);
CREATE TABLE IF NOT EXISTS log_matches (
  match_id TEXT PRIMARY KEY, started_at TEXT NOT NULL, duration_s REAL,
  map TEXT, tank TEXT, result TEXT, steam_id TEXT);
-- XP of a match from Tyr's log (gamelog.resolve_xp rebuilds it on every import), the result it
-- gives with damage + assist, and when the server ended the match. Your own numbers only.
CREATE TABLE IF NOT EXISTS match_xp (
  match_id TEXT PRIMARY KEY, steam_id TEXT, xp INTEGER, xp_source TEXT, server_end_at TEXT,
  left_early INTEGER NOT NULL DEFAULT 0, xp_result TEXT, score INTEGER, score_exact INTEGER, conflict INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS accounts (steam_id TEXT PRIMARY KEY, name TEXT, last_seen TEXT);
CREATE TABLE IF NOT EXISTS log_events (at TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (at, kind));
CREATE TABLE IF NOT EXISTS builds (
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, tank TEXT NOT NULL,
  name TEXT NOT NULL, source TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS build_use (
  id INTEGER PRIMARY KEY AUTOINCREMENT, steam_id TEXT NOT NULL, tank TEXT NOT NULL,
  build_id INTEGER REFERENCES builds(id) ON DELETE SET NULL, since TEXT NOT NULL);
-- Icons read off your HUD by the desktop app: names and scores only, no pictures.
CREATE TABLE IF NOT EXISTS hud_reads (at TEXT PRIMARY KEY, slots TEXT NOT NULL);
-- From the replay, as JSON: your own loadout, your running totals, how many tanks each
-- team had left, and when the match proper began (see extract.py).
CREATE TABLE IF NOT EXISTS match_extra (
  match_id TEXT PRIMARY KEY REFERENCES matches(match_id) ON DELETE CASCADE, data TEXT NOT NULL);
-- Every tank every few seconds from the replay (detail.samples), so questions across
-- matches need no replay decoding. One sample_keys row per player in a match keeps the
-- long match id out of each sample. Whole numbers: t seconds into the replay, x and y in
-- decimetres, hp, running damage dealt and taken, spotted 0/1, shells fired and abilities
-- used since the last sample, ally metres to the nearest teammate, energy whole percent of the
-- tank's maximum, state a bit mask (replay_state.STATE_TAGS, RELOAD_BIT). NULL = not in the replay.
CREATE TABLE IF NOT EXISTS sample_keys (
  id INTEGER PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(match_id) ON DELETE CASCADE,
  name TEXT NOT NULL, UNIQUE (match_id, name));
CREATE TABLE IF NOT EXISTS match_samples (
  key INTEGER NOT NULL REFERENCES sample_keys(id) ON DELETE CASCADE, t INTEGER NOT NULL,
  x INTEGER, y INTEGER, hp INTEGER, dealt INTEGER, taken INTEGER, spotted INTEGER,
  fired INTEGER, ability INTEGER, ally INTEGER, energy INTEGER, state INTEGER, PRIMARY KEY (key, t)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS deaths_by_match ON deaths(match_id);
CREATE INDEX IF NOT EXISTS players_by_steam ON match_players(steam_id);
CREATE INDEX IF NOT EXISTS players_by_tank ON match_players(tank);
CREATE INDEX IF NOT EXISTS matches_by_started ON matches(started_at);
CREATE INDEX IF NOT EXISTS matches_by_map ON matches(map);
CREATE INDEX IF NOT EXISTS log_matches_by_steam ON log_matches(steam_id, started_at);
"""
MATCH = ("started_at", "duration_s", "game_version", "map", "mode", "winning_team", "status")
PLAYER = ("name", "steam_id", "clan", "team", "party_id", "tank", "main_talent",
          "kills", "damage", "blocked", "assist", "damage_taken")
EXTRA = ("loadout", "my_stats", "team_alive", "phase_start", "telemetry", "recorder")


# Matches that count as played: the same rule as analytics.my_games.
# How big a text is without reading it: LENGTH counts its characters, so it reads all of it. New in SQLite 3.43.
SIZE = "OCTET_LENGTH" if sqlite3.sqlite_version_info >= (3, 43) else "LENGTH"
REAL_MATCH = "m.status != 'sandbox' AND COALESCE(m.mode, '') != 'Custom' AND m.duration_s > 0"
BATTLE_WINDOW = 150  # seconds; the Battles page only shows minutes


class Store:
    def __init__(self, path, init=True):
        if init:
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys = ON")
        self.db.execute("PRAGMA busy_timeout = 5000")
        self.db.execute("PRAGMA synchronous = NORMAL")
        self.db.execute("PRAGMA cache_size = -16384")
        self.db.execute("PRAGMA temp_store = MEMORY")
        if not init:
            return
        self.db.execute("PRAGMA journal_mode = WAL")
        view = self.db.execute("SELECT sql FROM sqlite_master WHERE name = 'match_winner'").fetchone()
        if view and "match_xp" not in view[0]:  # a view is never updated by IF NOT EXISTS
            self.db.execute("DROP VIEW match_winner")
        self.db.executescript(SCHEMA)
        for table, column, kind in (("log_matches", "steam_id", "TEXT"), ("match_players", "damage_taken", "INTEGER"),
                                    ("match_samples", "energy", "INTEGER"), ("match_samples", "state", "INTEGER")):
            if column not in {r["name"] for r in self.db.execute(f"PRAGMA table_info({table})")}:
                with self.db:
                    self.db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
        with self.db:  # stubs of replays read before the game finished writing them
            stubs = [r[0] for r in self.db.execute(
                "SELECT replay_sha256 FROM matches WHERE match_id LIKE 'replay:%' AND COALESCE(duration_s, 0) = 0"
                " AND NOT EXISTS (SELECT 1 FROM match_players p WHERE p.match_id = matches.match_id AND p.tank IS NOT NULL)")]
            for sha in stubs:
                self.db.execute("DELETE FROM matches WHERE replay_sha256=?", (sha,))
                self.db.execute("DELETE FROM replays WHERE sha256=?", (sha,))

    def close(self):
        self.db.close()

    def has_replay(self, sha):
        return self.db.execute("SELECT 1 FROM replays WHERE sha256=?", (sha,)).fetchone() is not None

    def save_failure(self, sha, archive_path, version, error):
        """Keeps any earlier good match from this replay."""
        with self.db:
            self._save_replay(sha, archive_path, None, version, error)

    def save_match(self, sha, archive_path, version, match):
        """Save everything or nothing. Returns False if a better replay of the
        same match is already stored (for example after a reconnect)."""
        with self.db:
            self._save_replay(sha, archive_path, match["match_id"], version, None)
            old = self.db.execute("SELECT replay_sha256, status, duration_s FROM matches WHERE match_id=?",
                                  (match["match_id"],)).fetchone()
            if old and old["replay_sha256"] != sha:
                rank = lambda m: (m["status"] == "complete", m["duration_s"] or 0)
                if rank(old) >= rank(match):
                    return False
            self.db.execute("DELETE FROM matches WHERE match_id=?", (match["match_id"],))
            self.db.execute(
                f"INSERT INTO matches (match_id, replay_sha256, warnings, {', '.join(MATCH)}) "
                f"VALUES ({', '.join('?' * (3 + len(MATCH)))})",
                (match["match_id"], sha, json.dumps(match["warnings"]), *(match[k] for k in MATCH)))
            self.db.executemany(
                f"INSERT INTO match_players (match_id, {', '.join(PLAYER)}) "
                f"VALUES ({', '.join('?' * (1 + len(PLAYER)))})",
                [(match["match_id"], *(p.get(k) for k in PLAYER)) for p in match["players"]])
            self._save_detail(match)
        return True

    def save_log_events(self, events):
        """Rank, MMR, tank XP and queue events from the log; repeats are ignored."""
        with self.db:
            self.db.executemany("INSERT OR IGNORE INTO log_events (at, kind, data) VALUES (?,?,?)",
                                [(when.isoformat(), kind, json.dumps(data)) for when, kind, data in events])

    def forget_log_matches(self, match_ids):
        """Drop log rows for custom games, which don't count."""
        with self.db:
            self.db.executemany("DELETE FROM log_matches WHERE match_id = ?", [(m,) for m in match_ids])

    def save_log_matches(self, found):
        """Matches known from the game's log. Returns how many were new."""
        count = lambda: self.db.execute("SELECT COUNT(*) FROM log_matches").fetchone()[0]
        before = count()
        with self.db:
            self.db.executemany(
                "INSERT INTO log_matches (match_id, started_at, duration_s, map, tank, result, steam_id)"
                " VALUES (:match_id, :started_at, :duration_s, :map, :tank, :result, :steam_id)"
                " ON CONFLICT(match_id) DO UPDATE SET duration_s=COALESCE(excluded.duration_s, duration_s),"
                " tank=COALESCE(excluded.tank, tank), result=COALESCE(excluded.result, result), steam_id=COALESCE(excluded.steam_id, steam_id)", found)
            self.db.executemany(
                "INSERT INTO accounts VALUES (:steam_id, :player, :started_at) ON CONFLICT(steam_id) DO UPDATE SET"
                " name=COALESCE(excluded.name, name), last_seen=MAX(last_seen, excluded.last_seen)",
                [m for m in found if m["steam_id"]])
        return count() - before

    def save_battles(self, steam_id, rows):
        """Results read from Tyr's Battles page. Each row needs `ended_at` in the
        PC's local time. Returns (saved, rows that fit no single known match)."""
        known = [dict(r) for r in self.db.execute(
            "SELECT * FROM log_matches WHERE steam_id=? AND duration_s IS NOT NULL", (steam_id,))]
        saved, lost = 0, []
        with self.db:
            for row in rows:
                ended = datetime.fromisoformat(row["ended_at"])
                fits = [m for m in known if m["map"] == row["map"] and m["tank"] in (None, row["tank"]) and abs(
                    (datetime.fromisoformat(m["started_at"]) + timedelta(seconds=m["duration_s"]) - ended).total_seconds()) <= BATTLE_WINDOW]
                if len(fits) != 1:
                    lost.append(row)
                    continue
                self.db.execute("INSERT OR REPLACE INTO battles VALUES (:match_id,:steam_id,:result,:damage,:assist,:blocked,:kills,:xp)",
                                {**row, "match_id": fits[0]["match_id"], "steam_id": steam_id})
                saved += 1
        return saved, lost

    def _save_detail(self, match):
        key, own = match["match_id"], match.get("loadout") or {}
        for p in match["players"]:
            # Your own talents aren't sent as tags; the loadout read from the replay has them.
            if p["name"] == own.get("player") and own.get("talents") is not None and not p.get("talents"):
                p = {**p, "talents": own["talents"] + [own["keystone"]] * bool(own["keystone"])}
                p["components"] = p.get("components") or own["components"]
            self.db.executemany("INSERT OR IGNORE INTO build_parts VALUES (?,?,?,?)", [
                (key, p["name"], kind, part)
                for kind, parts in (("talent", p.get("talents", ())), ("component", p.get("components", ())),
                                    ("shell", p.get("shells", ())))
                for part in parts])
        if any(match.get(k) for k in EXTRA):
            self.db.execute("INSERT INTO match_extra VALUES (?,?)",
                            (key, json.dumps({k: match.get(k) for k in EXTRA}, separators=(",", ":"))))
        self.db.executemany("INSERT INTO deaths VALUES (?,?,?,?,?,?)", [
            (key, d["victim"], d["killer"], d["t"], d["x"], d["y"]) for d in match.get("deaths", ())])
        self.db.executemany("INSERT INTO timelines VALUES (?,?,?,?)", [
            (key, p["name"], json.dumps(p["health"], separators=(",", ":")), json.dumps(p["track"], separators=(",", ":")))
            for p in match["players"] if p.get("health") or p.get("track")])
        for name, rows in (match.get("samples") or {}).items():
            sample_key = self.db.execute("INSERT INTO sample_keys (match_id, name) VALUES (?,?)", (key, name)).lastrowid
            self.db.executemany("INSERT INTO match_samples VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                                [(sample_key, *row, *(None,) * (12 - len(row))) for row in rows])

    def save_skipped(self, sha, archive_path, version, match_id):
        """A replay read no further because a fuller one of the same match is saved."""
        with self.db:
            self._save_replay(sha, archive_path, match_id, version, None)

    def fuller_copy(self, sha, match_id, size, archive_dir):
        """Whether the match is already saved from another, larger replay in the archive."""
        if not match_id:
            return False
        row = self.db.execute("SELECT replay_sha256 FROM matches WHERE match_id=?", (match_id,)).fetchone()
        if not row or row["replay_sha256"] == sha:
            return False
        other = Path(archive_dir) / f"{row['replay_sha256']}.replay"
        return other.exists() and other.stat().st_size > size

    def _save_replay(self, sha, archive_path, match_id, version, error):
        self.db.execute(
            "INSERT INTO replays (sha256, archive_path, match_id, extractor_version, error) "
            "VALUES (?,?,?,?,?) ON CONFLICT(sha256) DO UPDATE SET archive_path=excluded.archive_path, "
            "match_id=COALESCE(excluded.match_id, match_id), "
            "extractor_version=excluded.extractor_version, error=excluded.error",
            (sha, Path(archive_path).name, match_id, version, error))

    def outdated(self, version, everything=False):
        """Replays to read again. Without a version, only those that failed or were never read."""
        return self.db.execute(
            "SELECT * FROM replays WHERE ? OR error IS NOT NULL OR extractor_version IS NULL OR extractor_version < ?",
            (everything, version)).fetchall()

    def setting(self, key):
        row = self.db.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return row["value"] if row else None

    def set_setting(self, key, value):
        with self.db:
            self.db.execute("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                            (key, value))

    def me(self):
        """Steam ID of the active player: the saved choice, then the account that
        played last on this PC, then the only one present in every match."""
        saved = self.setting("me")
        if saved:
            return saved
        local = self.db.execute("SELECT steam_id FROM accounts ORDER BY last_seen DESC LIMIT 1").fetchone()
        if local:
            return local["steam_id"]
        total = self.db.execute("SELECT COUNT(*) FROM matches").fetchone()[0]
        seen = Counter(r["steam_id"] for r in self.db.execute(
            "SELECT steam_id FROM match_players WHERE steam_id IS NOT NULL"))
        always = [steam_id for steam_id, n in seen.items() if n == total]
        return always[0] if total >= 3 and len(always) == 1 else None

    def people(self):
        """Everyone who can be the active player: this PC's accounts first, then
        players seen in replays, most games first."""
        rows = self.db.execute(
            "SELECT steam_id, MAX(local) AS local, SUM(games) AS games FROM ("
            " SELECT steam_id, 1 AS local, 0 AS games FROM accounts UNION ALL"
            " SELECT steam_id, 0, COUNT(*) FROM match_players p JOIN matches m USING (match_id) WHERE steam_id IS NOT NULL"
            f" AND {REAL_MATCH} GROUP BY steam_id UNION ALL"
            " SELECT l.steam_id, 0, COUNT(*) FROM log_matches l WHERE l.steam_id IS NOT NULL AND NOT EXISTS"
            f" (SELECT 1 FROM matches m JOIN match_players p USING (match_id) WHERE m.match_id = l.match_id AND p.steam_id = l.steam_id AND {REAL_MATCH})"
            " GROUP BY l.steam_id) GROUP BY steam_id"
            " ORDER BY local DESC, games DESC").fetchall()
        return [{"steam_id": r["steam_id"], "local": bool(r["local"]), "games": r["games"],
                 "name": self.name_of(r["steam_id"])} for r in rows]

    def name_of(self, steam_id):
        row = self.db.execute(
            "SELECT name FROM (SELECT p.name, m.started_at AS seen FROM match_players p JOIN matches m USING (match_id)"
            " WHERE p.steam_id=:id UNION ALL SELECT name, last_seen FROM accounts WHERE steam_id=:id)"
            " WHERE name IS NOT NULL ORDER BY seen DESC LIMIT 1", {"id": steam_id}).fetchone()
        return row["name"] if row else None

    def find_player(self, name):
        return [r["steam_id"] for r in self.db.execute(
            "SELECT DISTINCT steam_id FROM match_players WHERE name=? AND steam_id IS NOT NULL", (name,))]

    def my_matches(self, steam_id):
        return self.db.execute(
            "SELECT m.*, p.name, p.team, p.tank, p.main_talent, p.kills, p.damage, p.blocked, p.assist "
            "FROM matches m LEFT JOIN match_players p ON p.match_id=m.match_id AND p.steam_id=? "
            "ORDER BY m.started_at", (steam_id,)).fetchall()
