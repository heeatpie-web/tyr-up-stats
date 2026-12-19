"""Automatic SQLite backups with tiered retention.

Uses SQLite's online backup API so backups are consistent even while WAL mode is
active and other readers/writers are open. Files are written to `<data>/backups/`
via a temporary file and atomically renamed into place.
"""
import os
import sqlite3
from datetime import datetime, timedelta
from pathlib import Path

PREFIX = "tyr-backup-"
SUFFIX = ".db"
DEFAULT_INTERVAL_HOURS = 6
MAX_BACKUPS = 15
KEEP_RECENT = 4       # newest snapshots within the last 24h
KEEP_DAILY = 7        # one per day for the last 7 days
KEEP_WEEKLY = 4       # one per ISO week for the last 4 weeks


def backup_dir(db_path):
    return Path(db_path).parent / "backups"


def _parse_stamp(path):
    name = path.name
    if not (name.startswith(PREFIX) and name.endswith(SUFFIX)):
        return None
    raw = name[len(PREFIX):-len(SUFFIX)]
    try:
        return datetime.strptime(raw, "%Y-%m-%d-%H%M%S")
    except ValueError:
        return None


def list_backups(db_path):
    """All managed backups, newest first: [{name, path, at, bytes}]."""
    folder = backup_dir(db_path)
    if not folder.exists():
        return []
    found = []
    for path in folder.glob(f"{PREFIX}*{SUFFIX}"):
        stamp = _parse_stamp(path)
        if not stamp:
            continue
        try:
            size = path.stat().st_size
        except OSError:
            continue
        found.append({"name": path.name, "path": path, "at": stamp, "bytes": size})
    return sorted(found, key=lambda item: item["at"], reverse=True)


def plan_prune(items, now=None, keep_recent=KEEP_RECENT, keep_daily=KEEP_DAILY,
               keep_weekly=KEEP_WEEKLY, max_backups=MAX_BACKUPS):
    """Return backup items to delete under tiered retention. Always keeps the newest."""
    if len(items) <= 1:
        return []
    now = now or datetime.now()
    ordered = sorted(items, key=lambda item: item["at"], reverse=True)
    keep = {ordered[0]["name"]}

    # Tier 1: up to `keep_recent` backups inside the last 24 hours.
    day_ago = now - timedelta(hours=24)
    recent_kept = 0
    for item in ordered:
        if item["at"] >= day_ago and recent_kept < keep_recent:
            keep.add(item["name"])
            recent_kept += 1

    # Tier 2: newest backup per calendar day for the last `keep_daily` days.
    week_ago = now - timedelta(days=keep_daily)
    days_seen = set()
    for item in ordered:
        day_key = item["at"].date()
        if item["at"] >= week_ago and day_key not in days_seen:
            keep.add(item["name"])
            days_seen.add(day_key)

    # Tier 3: newest backup per ISO week for the last `keep_weekly` weeks.
    month_ago = now - timedelta(weeks=keep_weekly)
    weeks_seen = set()
    for item in ordered:
        iso = item["at"].isocalendar()
        week_key = (iso.year, iso.week)
        if item["at"] >= month_ago and week_key not in weeks_seen:
            keep.add(item["name"])
            weeks_seen.add(week_key)

    kept = [item for item in ordered if item["name"] in keep]
    if len(kept) > max_backups:
        allowed = {item["name"] for item in kept[:max_backups]}
        keep = allowed
    return [item for item in ordered if item["name"] not in keep]


def prune(db_path, now=None):
    """Delete expired managed backups and return how many were removed."""
    removed = 0
    for item in plan_prune(list_backups(db_path), now=now):
        try:
            item["path"].unlink()
            removed += 1
        except OSError:
            continue
    return removed


def create_backup(db_path, now=None, prune_after=True):
    """Create one consistent SQLite backup of `db_path`. Returns metadata dict."""
    source_path = Path(db_path)
    if not source_path.exists():
        return None
    now = now or datetime.now()
    folder = backup_dir(source_path)
    folder.mkdir(parents=True, exist_ok=True)
    name = f"{PREFIX}{now.strftime('%Y-%m-%d-%H%M%S')}{SUFFIX}"
    target = folder / name
    partial = target.with_suffix(".partial")
    src = sqlite3.connect(str(source_path), timeout=10)
    dst = sqlite3.connect(str(partial), timeout=10)
    try:
        src.backup(dst)
        check = dst.execute("PRAGMA integrity_check(1)").fetchone()
        if not check or check[0] != "ok":
            raise sqlite3.DatabaseError(f"Backup integrity check failed: {check[0] if check else 'empty'}")
    except Exception:
        dst.close()
        src.close()
        partial.unlink(missing_ok=True)
        raise
    else:
        dst.close()
        src.close()
    os.replace(partial, target)
    removed = prune(source_path, now=now) if prune_after else 0
    return {"name": name, "path": str(target), "at": now.isoformat(timespec="seconds"),
            "bytes": target.stat().st_size, "pruned": removed}


def _last_modified(db_path):
    """Latest mtime across the SQLite file and its WAL file, or None if unavailable."""
    times = []
    for suffix in ("", "-wal"):
        p = Path(f"{db_path}{suffix}")
        try:
            if p.exists() and p.stat().st_size > 0:
                times.append(p.stat().st_mtime)
        except OSError:
            continue
    return max(times) if times else None


def maybe_backup(db_path, min_interval_hours=DEFAULT_INTERVAL_HOURS, now=None):
    """Create a backup only if none exists or the newest is older than `min_interval_hours`
    (and, on the real clock, only when the database or WAL changed since the last backup)."""
    real_clock = now is None
    now = now or datetime.now()
    existing = list_backups(db_path)
    if existing:
        if (now - existing[0]["at"]) < timedelta(hours=min_interval_hours):
            return None
        if real_clock:
            mtime = _last_modified(db_path)
            if mtime is not None and mtime <= existing[0]["at"].timestamp():
                return None
    return create_backup(db_path, now=now)


def summary(db_path):
    """Compact status dict safe to return from /api/health."""
    items = list_backups(db_path)
    return {
        "count": len(items),
        "total_bytes": sum(item["bytes"] for item in items),
        "latest_at": items[0]["at"].isoformat(timespec="seconds") if items else None,
        "latest_name": items[0]["name"] if items else None,
        "folder": str(backup_dir(db_path)),
    }
