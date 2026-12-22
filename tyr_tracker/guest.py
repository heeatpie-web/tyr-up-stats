"""Replays that aren't yours: opened from a file somebody sent, to watch in the match viewer.

They live in their own folder and database (data/guest/), never in tyr.db, so no query over
your matches, builds or records can count them. The file you opened is only read.
"""
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

from . import importer, tanks
from .extract import EXTRACTOR_VERSION
from .store import Store

MAX_REPLAY = 128 * 1024 * 1024  # bytes; a 15 minute match is under 20 MB
READ_MOST = 10 * 60             # seconds before a file that never finishes reading is given up on
NOT_A_REPLAY = "That isn't a Tyr replay file."


def folder(data_dir):
    return Path(data_dir) / "guest"


def exists(data_dir):
    return (folder(data_dir) / "guest.db").exists()


def open_store(data_dir):
    return Store(folder(data_dir) / "guest.db")


def looks_like_replay(data):
    return len(data) > 64 and int.from_bytes(data[:4], "little") == importer.MAGIC


def keep(data_dir, data):
    """Save the bytes of an opened replay and return its SHA-256. Raises ValueError if it isn't one."""
    if not looks_like_replay(data):
        raise ValueError(NOT_A_REPLAY)
    place = folder(data_dir)
    place.mkdir(parents=True, exist_ok=True)
    incoming = place / f"incoming-{os.getpid()}-{threading.get_ident()}.tmp"
    try:
        incoming.write_bytes(data)
        return importer.archive(incoming, place / "replays", settle=-1)[0]
    finally:
        incoming.unlink(missing_ok=True)


def read(data_dir, sha, extract=importer.extract):
    """Decode a kept replay into the guest database. Returns importer.process's result."""
    store = open_store(data_dir)
    try:
        path = folder(data_dir) / "replays" / f"{sha}.replay"
        result = importer.process(store, sha, path, extract)
        if result["status"] == "unfinished":
            message = "This replay has no match in it. Tyr may still have been writing it."
            store.save_failure(sha, path, EXTRACTOR_VERSION, message)
            result = {"status": "failed", "error": message}
        return result
    finally:
        store.close()


def _row(store, sha):
    return store.db.execute("SELECT * FROM replays WHERE sha256 = ?", (sha,)).fetchone()


class Jobs:
    """Reading runs in its own low-priority process, so the dashboard stays quick and a file
    that crashes or hangs the decoder can't take the app with it."""

    def __init__(self, data_dir, start=None):
        self.data_dir, self.start = Path(data_dir), start or self._start
        self.running, self.lock = {}, threading.Lock()

    def _start(self, sha):
        frozen = getattr(sys, "frozen", False)
        command = [sys.executable] if frozen else [sys.executable, "-m", "tyr_tracker"]
        return subprocess.Popen(
            [*command, "--data", str(self.data_dir), "read-guest", sha],
            cwd=None if frozen else Path(__file__).resolve().parent.parent,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0))

    def add(self, data):
        """Keep an opened file and start reading it, unless it was read before. Returns its state."""
        sha = keep(self.data_dir, data)
        store = open_store(self.data_dir)
        try:
            row = _row(store, sha)
        finally:
            store.close()
        with self.lock:
            if sha not in self.running and not (row and not row["error"] and row["extractor_version"] == EXTRACTOR_VERSION):
                self.running[sha] = (self.start(sha), time.monotonic())
        return self.state(sha)

    def state(self, sha):
        """{"state": "reading" | "ready" | "failed", ...} for one opened replay, or None."""
        with self.lock:
            job = self.running.get(sha)
            if job:
                process, since = job
                if process.poll() is None:
                    if time.monotonic() - since < READ_MOST:
                        return {"id": sha, "state": "reading", "seconds": round(time.monotonic() - since)}
                    process.kill()
                del self.running[sha]
        if not exists(self.data_dir):
            return None
        store = open_store(self.data_dir)
        try:
            row = _row(store, sha)
        finally:
            store.close()
        if not row:
            return {"id": sha, "state": "failed", "error": "This replay couldn't be read."} if job else None
        if row["error"] or not row["match_id"]:
            return {"id": sha, "state": "failed", "error": row["error"] or "This replay couldn't be read."}
        return {"id": sha, "state": "ready", "match_id": row["match_id"]}


def viewpoint(db, me, match_id):
    """Whose eyes to show a match through: yours if you played in it, else whoever recorded it.
    Returns (steam_id, name), or (None, None) when the replay doesn't say."""
    players = db.execute("SELECT name, steam_id FROM match_players WHERE match_id = ?", (match_id,)).fetchall()
    extra = db.execute("SELECT data FROM match_extra WHERE match_id = ?", (match_id,)).fetchone()
    recorder = (json.loads(extra["data"]) if extra else {}).get("recorder")
    for wanted in (lambda p: me and p["steam_id"] == me, lambda p: recorder and p["name"] == recorder):
        for p in players:
            if p["steam_id"] and wanted(p):
                return p["steam_id"], p["name"]
    return None, None


def matches(data_dir, me=None):
    """Every opened match, newest opened first."""
    if not exists(data_dir):
        return []
    store = open_store(data_dir)
    try:
        out = []
        for m in store.db.execute("SELECT m.*, r.imported_at FROM matches m JOIN replays r ON r.sha256 = m.replay_sha256"
                                  " ORDER BY r.imported_at DESC, m.rowid DESC").fetchall():
            steam_id, name = viewpoint(store.db, me, m["match_id"])
            p = store.db.execute("SELECT tank, team, damage, kills FROM match_players WHERE match_id = ? AND steam_id = ?",
                                 (m["match_id"], steam_id)).fetchone()
            known = p is not None and p["team"] is not None and m["winning_team"] is not None
            out.append({"match_id": m["match_id"], "map": m["map"], "started_at": m["started_at"], "duration_s": m["duration_s"],
                        "opened_at": m["imported_at"].replace(" ", "T") + "Z", "player": name, "you": bool(me) and steam_id == me,
                        "tank_name": tanks.display_name(p["tank"]) if p else None, "damage": p["damage"] if p else None,
                        "kills": p["kills"] if p else None, "won": m["winning_team"] == p["team"] if known else None})
        return out
    finally:
        store.close()


def remove(data_dir, match_id):
    """Forget an opened match and delete the app's own copies of its replay."""
    if not exists(data_dir):
        return False
    store = open_store(data_dir)
    try:
        shas = [r["sha256"] for r in store.db.execute("SELECT sha256 FROM replays WHERE match_id = ?", (match_id,))]
        with store.db:
            found = store.db.execute("DELETE FROM matches WHERE match_id = ?", (match_id,)).rowcount
            store.db.execute("DELETE FROM replays WHERE match_id = ?", (match_id,))
    finally:
        store.close()
    for sha in shas:
        (folder(data_dir) / "replays" / f"{sha}.replay").unlink(missing_ok=True)
    return bool(found)
