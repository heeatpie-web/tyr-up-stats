"""SQLite storage. One row per replay file, match, and player in a match."""
import json
import sqlite3
from collections import Counter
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
CREATE TABLE IF NOT EXISTS log_matches (
  match_id TEXT PRIMARY KEY, started_at TEXT NOT NULL, duration_s REAL,
  map TEXT, tank TEXT, result TEXT);
CREATE INDEX IF NOT EXISTS deaths_by_match ON deaths(match_id);
CREATE INDEX IF NOT EXISTS players_by_steam ON match_players(steam_id);
"""
MATCH = ("started_at", "duration_s", "game_version", "map", "mode", "winning_team", "status")
PLAYER = ("name", "steam_id", "clan", "team", "party_id", "tank", "main_talent",
          "kills", "damage", "blocked", "assist")


class Store:
    def __init__(self, path):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys = ON")
        self.db.execute("PRAGMA journal_mode = WAL")
        self.db.executescript(SCHEMA)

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
                [(match["match_id"], *(p[k] for k in PLAYER)) for p in match["players"]])
            self._save_detail(match)
        return True

    def save_log_matches(self, found):
        """Matches known from the game's log. Returns how many were new."""
        count = lambda: self.db.execute("SELECT COUNT(*) FROM log_matches").fetchone()[0]
        before = count()
        with self.db:
            self.db.executemany(
                "INSERT INTO log_matches VALUES (:match_id, :started_at, :duration_s, :map, :tank, :result)"
                " ON CONFLICT(match_id) DO UPDATE SET duration_s=COALESCE(excluded.duration_s, duration_s),"
                " tank=COALESCE(excluded.tank, tank), result=COALESCE(excluded.result, result)", found)
        return count() - before

    def _save_detail(self, match):
        key = match["match_id"]
        self.db.executemany("INSERT INTO build_parts VALUES (?,?,?,?)", [
            (key, p["name"], kind, part) for p in match["players"]
            for kind, parts in (("talent", p.get("talents", ())), ("component", p.get("components", ())))
            for part in parts])
        self.db.executemany("INSERT INTO deaths VALUES (?,?,?,?,?,?)", [
            (key, d["victim"], d["killer"], d["t"], d["x"], d["y"]) for d in match.get("deaths", ())])
        self.db.executemany("INSERT INTO timelines VALUES (?,?,?,?)", [
            (key, p["name"], json.dumps(p["health"]), json.dumps(p["track"])) for p in match["players"]
            if p.get("health") or p.get("track")])

    def _save_replay(self, sha, archive_path, match_id, version, error):
        self.db.execute(
            "INSERT INTO replays (sha256, archive_path, match_id, extractor_version, error) "
            "VALUES (?,?,?,?,?) ON CONFLICT(sha256) DO UPDATE SET archive_path=excluded.archive_path, "
            "match_id=COALESCE(excluded.match_id, match_id), "
            "extractor_version=excluded.extractor_version, error=excluded.error",
            (sha, str(archive_path), match_id, version, error))

    def outdated(self, version, everything=False):
        return self.db.execute(
            "SELECT * FROM replays WHERE ? OR error IS NOT NULL OR extractor_version < ?",
            (everything, version)).fetchall()

    def setting(self, key):
        row = self.db.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return row["value"] if row else None

    def set_setting(self, key, value):
        with self.db:
            self.db.execute("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                            (key, value))

    def me(self):
        """Steam ID of the tracked player: the saved choice, or the only one
        present in every match once there are at least three."""
        saved = self.setting("me")
        if saved:
            return saved
        total = self.db.execute("SELECT COUNT(*) FROM matches").fetchone()[0]
        seen = Counter(r["steam_id"] for r in self.db.execute(
            "SELECT steam_id FROM match_players WHERE steam_id IS NOT NULL"))
        always = [steam_id for steam_id, n in seen.items() if n == total]
        return always[0] if total >= 3 and len(always) == 1 else None

    def find_player(self, name):
        return [r["steam_id"] for r in self.db.execute(
            "SELECT DISTINCT steam_id FROM match_players WHERE name=? AND steam_id IS NOT NULL", (name,))]

    def my_matches(self, steam_id):
        return self.db.execute(
            "SELECT m.*, p.name, p.team, p.tank, p.main_talent, p.kills, p.damage, p.blocked, p.assist "
            "FROM matches m LEFT JOIN match_players p ON p.match_id=m.match_id AND p.steam_id=? "
            "ORDER BY m.started_at", (steam_id,)).fetchall()
