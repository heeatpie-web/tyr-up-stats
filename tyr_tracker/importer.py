"""Find finished replays, keep a copy, then read them into the database.

Tyr reuses about ten file names, so copying comes first: a decoder problem must
never cost us the original. Nothing in the game's folder is ever changed.
"""
import hashlib
import os
import re
import sqlite3
import struct
import time
from pathlib import Path

from .extract import EXTRACTOR_VERSION, extract, peek_match_id

MAGIC = 0x1CA2E27F
SETTLE_SECONDS = 15
# Tyr flushes live replays every ~30-35 s while a match is running; wait past that before reading.
LIVE_SETTLE_SECONDS = 55


def saved_dir():
    return Path(os.environ["LOCALAPPDATA"]) / "Tyr" / "Saved"


def replay_count_setting(saved=None):
    """Tyr's "replays to keep" setting, or None if it can't be read."""
    path = (saved or saved_dir()) / "SaveGames" / "SharedGameSettings.sav"
    try:
        data = path.read_bytes()
    except OSError:
        return None
    # name, type, 4 bytes, value size (4), 1 flag byte, then the value
    hit = re.search(rb"ReplayCount\0.{4}IntProperty\0.{4}\x04\0\0\0.(.{4})", data, re.S)
    return struct.unpack("<i", hit.group(1))[0] if hit else None


def _stamp(path):
    stat = path.stat()
    return stat.st_size, stat.st_mtime_ns


def archive(source, archive_dir, settle=SETTLE_SECONDS):
    """Copy a finished replay. Returns (sha256, path), or None if it is still
    being written, changed while we read it, or isn't a replay."""
    before = _stamp(source)
    if time.time() - before[1] / 1e9 < settle:
        return None
    data = source.read_bytes()
    if _stamp(source) != before or len(data) < 4 or struct.unpack("<I", data[:4])[0] != MAGIC:
        return None
    sha = hashlib.sha256(data).hexdigest()
    target = archive_dir / f"{sha}.replay"
    if not target.exists():
        archive_dir.mkdir(parents=True, exist_ok=True)
        partial = target.with_suffix(".partial")
        partial.write_bytes(data)
        os.replace(partial, target)
    return sha, target


def process(store, sha, path, read=extract):
    try:
        match = read(path)
    except Exception as error:  # an unreadable replay must not stop the rest
        message = f"{type(error).__name__}: {error}"
        store.save_failure(sha, path, EXTRACTOR_VERSION, message)
        return {"status": "failed", "error": message}
    if not match.get("duration_s") and not match.get("players"):
        # Tyr writes a small stub when a match starts and the rest when it ends.
        return {"status": "unfinished"}
    try:
        match["stored"] = store.save_match(sha, path, EXTRACTOR_VERSION, match)
    except sqlite3.OperationalError:
        # Locked or busy: nothing is recorded, so the archive scan tries again next pass.
        raise
    except Exception as error:  # bad data: recorded, so it doesn't fail every pass
        message = f"could not save: {type(error).__name__}: {error}"
        store.save_failure(sha, path, EXTRACTOR_VERSION, message)
        return {"status": "failed", "error": message}
    return match


def game_running():
    """Whether Tyr is running, on Windows. False if that can't be told."""
    if os.name != "nt":
        return False
    import subprocess
    try:
        out = subprocess.run(["tasklist", "/FI", "IMAGENAME eq TyrClient-Win64-Shipping.exe", "/NH", "/FO", "CSV"],
                             capture_output=True, text=True, timeout=10,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout
    except (OSError, subprocess.SubprocessError):
        return False
    return "TyrClient-Win64-Shipping" in out


def skip(store, sha, path, archive_dir, match_id):
    """Tyr sometimes also writes a short replay of a match it saves in full. Reading
    that one changes nothing, so it is only recorded as seen."""
    if not store.fuller_copy(sha, match_id, path.stat().st_size, archive_dir):
        return None
    store.save_skipped(sha, path, EXTRACTOR_VERSION, match_id)
    return {"status": "skipped", "match_id": match_id}


def import_folder(store, demos, archive_dir, settle=SETTLE_SECONDS, read=extract, seen=None, starting=None, decode=True,
                  peek=peek_match_id):
    """Import new replays, yielding (file name, result). Pass the same `seen`
    dict on every call to skip files that haven't changed."""
    seen = {} if seen is None else seen
    waiting = []
    sources = []
    for source in demos.glob("*.replay"):
        try:
            sources.append((source.stat().st_mtime, source))
        except OSError:
            continue
    for _, source in sorted(sources, key=lambda pair: pair[0]):
        try:
            stamp = _stamp(source)
            if seen.get(source.name) == stamp:
                continue
            copied = archive(source, archive_dir, settle)
        except OSError:  # locked or replaced by the game; try again next time
            continue
        if copied is None:
            continue
        seen[source.name] = stamp
        if not store.has_replay(copied[0]):
            waiting.append((source.name, *copied))
    # Copies that were never read: kept while Tyr was running, or left by a pass that
    # stopped part way. The game may have reused their file names since, so the
    # archive, not the game's folder, is what decides what still needs reading.
    named = {sha for _, sha, _ in waiting}
    if archive_dir.exists():
        archived = []
        for path in archive_dir.glob("*.replay"):
            try:
                archived.append((path.stat().st_mtime, path))
            except OSError:
                continue
        for _, path in sorted(archived, key=lambda pair: pair[0]):
            if path.stem not in named and not store.has_replay(path.stem):
                waiting.append((path.stem[:12], path.stem, path))
                named.add(path.stem)
    if not decode:  # every copy is safe; reading waits for a later pass
        return
    # Every copy is safe before any slow decoding starts.
    for number, (name, sha, path) in enumerate(waiting, 1):
        if starting:
            starting(f"Reading new replay {name}", number, len(waiting))
        result = skip(store, sha, path, archive_dir, peek(path)) or process(store, sha, path, read)
        if result["status"] == "unfinished":
            # The finished file has a new size and time, so it is read again then.
            path.unlink(missing_ok=True)
        yield name, result


WAKE_SETTLE = SETTLE_SECONDS + 1  # a second past what archive() waits for, so the early pass can copy it


def wake_reason(demos, seen, woke, last_pass, requested=None, now=None, settle=WAKE_SETTLE):
    """Whether the watcher should start its next pass now instead of at its interval:
    "refresh" when the app asked after the last pass started (`requested` and `last_pass`
    are epoch seconds), "replay" when Tyr finished writing a replay the importer hasn't
    copied, else None. `seen` is import_folder's dict; `woke` remembers files that already
    caused a pass, so one that never copies (not a replay, or still locked) wakes it once.
    The small stub Tyr writes at match start wakes it once too, then sits in `seen`."""
    if requested is not None and requested > last_pass:
        return "refresh"
    now = time.time() if now is None else now
    try:
        files = list(demos.glob("*.replay"))
    except OSError:
        return None
    for source in files:
        try:
            stamp = _stamp(source)
        except OSError:
            continue
        if stamp in (seen.get(source.name), woke.get(source.name)) or now - stamp[1] / 1e9 < settle:
            continue
        woke[source.name] = stamp
        return "replay"
    return None


def reprocess(store, archive_dir, everything=False, read=extract, starting=None, unread_only=False):
    """Reads saved replays again; `unread_only` leaves alone those an older version read fine.
    Looks in the current archive folder, so moving the app folder is safe."""
    rows = store.outdated(None if unread_only else EXTRACTOR_VERSION, everything)
    for number, row in enumerate(rows, 1):
        path = archive_dir / f"{row['sha256']}.replay"
        if not path.exists():
            continue
        if starting:
            starting("Reading saved replays again", number, len(rows))
        yield path.name[:12], (skip(store, row["sha256"], path, archive_dir, row["match_id"])
                               or process(store, row["sha256"], path, read))
