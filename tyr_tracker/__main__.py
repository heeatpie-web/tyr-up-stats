import argparse
import json
import os
import re
import sys
import time
from datetime import datetime
from pathlib import Path

from . import coach, backup, gamelog, guest, importer, server, tanks
from .store import Store

DEFAULT_DATA = Path(__file__).resolve().parent.parent / "data"


def show(name, result):
    if result["status"] == "failed":
        print(f"{name}: could not be read ({result['error']}). The original is archived.")
        return
    if result["status"] == "unfinished":
        print(f"{name}: still being written by the game")
        return
    if result["status"] == "skipped":
        print(f"{name}: a shorter copy of a match already saved from a fuller replay")
        return
    note = "" if result["stored"] else " (a fuller replay of this match is already saved)"
    print(f"{name}: {result['map']}, {result['status']}{note}")
    for warning in result["warnings"]:
        print(f"    check: {warning}")


def check_saving(saved):
    if importer.replay_count_setting(saved) == 0:
        print("WARNING: Tyr is set to keep 0 replays, so new matches may not be saved. "
              "Check the replay setting in the game.")


def history(store):
    me = store.me()
    if not me:
        sys.exit('I can\'t tell which player you are yet. Run: python -m tyr_tracker me "YourName"')
    print(f"{'Started':16} {'Map':16} {'Tank':9} {'Result':7} {'K':>2} {'Damage':>6} {'Block':>6} {'Assist':>6}  Version")
    for m in store.my_matches(me):
        if m["status"] == "sandbox":
            continue
        known = m["winning_team"] is not None and m["team"] is not None
        result = ("Win" if m["winning_team"] == m["team"] else "Loss") if known else "?"
        stat = lambda key: "-" if m[key] is None else m[key]
        print(f"{(m['started_at'] or '?')[:16].replace('T', ' '):16} {m['map'] or '?':16} "
              f"{tanks.display_name(m['tank']) or '?':9} {result:7} {stat('kills'):>2} {stat('damage'):>6} "
              f"{stat('blocked'):>6} {stat('assist'):>6}  {m['game_version']}"
              f"{'  (has warnings)' if json.loads(m['warnings']) else ''}")


WAKE_STEP = 1.5  # seconds between looks while the watcher waits for its next pass


def requested_at(value):
    """The `refresh_requested` setting (epoch seconds as text) as a number, or None."""
    try:
        return float(value) if value else None
    except ValueError:
        return None


def finish_refresh(store, asked):
    """Clear the refresh request this pass answered, unless the app asked again meanwhile."""
    try:
        if asked and store.setting("refresh_requested") == asked:
            store.set_setting("refresh_requested", "")
    except Exception:  # a locked database: the request is older than the next pass anyway
        pass


def wait(store, demos, seen, woke, last_pass, seconds, sleep=time.sleep, clock=time.time):
    """Sleep until the next pass is due, or less when the app's refresh button was clicked or
    Tyr finished writing a replay (importer.wake_reason). Returns why it woke early, or None."""
    deadline = clock() + seconds
    while clock() < deadline:
        sleep(min(WAKE_STEP, max(0, deadline - clock())))
        try:
            asked = requested_at(store.setting("refresh_requested"))
        except Exception:  # locked: look again next step
            asked = None
        reason = importer.wake_reason(demos, seen, woke, last_pass, asked,
                                      settle=importer.LIVE_SETTLE_SECONDS + 1 if importer.game_running() else importer.WAKE_SETTLE)
        if reason:
            return reason
    return None


def main():
    for stream in (sys.stdout, sys.stderr):
        if stream:  # None under pythonw
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(prog="tyr_tracker", description="Local stat tracker for Tyr")
    parser.add_argument("--data", type=Path, default=Path(os.environ.get("TYR_TRACKER_DATA", DEFAULT_DATA)))
    parser.add_argument("--saved", type=Path, default=None, help="Tyr's Saved folder")
    commands = parser.add_subparsers(dest="command", required=True)
    app = commands.add_parser("app", help="open the dashboard and import while it is open")
    app.add_argument("--no-window", action="store_true", help="only serve it; open the address yourself")
    app.add_argument("--no-watch", action="store_true", help="don't import new replays")
    serve = commands.add_parser("serve", help="used by the desktop app")
    serve.add_argument("--port", type=int, default=0)
    serve.add_argument("--no-watch", action="store_true")
    commands.add_parser("import", help="import finished replays once")
    commands.add_parser("watch", help="keep importing as you play").add_argument(
        "--tied", action="store_true", help="stop when the program that started this one stops")
    commands.add_parser("history", help="list your matches")
    commands.add_parser("me", help="set which player is you").add_argument("name")
    commands.add_parser("reprocess", help="re-read archived replays").add_argument("--all", action="store_true")
    commands.add_parser("open", help="add somebody else's replay to the viewer, apart from your own matches").add_argument("file", type=Path)
    commands.add_parser("read-guest", help="used by the app to read an opened replay").add_argument("sha")
    notes = commands.add_parser("coach", help="print your numbers as facts for personal feedback, or keep the notes written from them")
    notes.add_argument("--save", type=Path, help="a JSON list of notes: title, text, try, tone, cites")
    notes.add_argument("--next", type=int, metavar="N", help="print the facts of your N newest matches that have no notes yet")
    notes.add_argument("--match", metavar="LABEL", help="one match, by the label --next gives it: print its facts, or with --save keep its notes")
    args = parser.parse_args()

    if args.command == "open":
        try:
            sha = guest.keep(args.data, args.file.read_bytes())
        except (OSError, ValueError) as error:
            sys.exit(str(error))
        return show(args.file.name, guest.read(args.data, sha))
    if args.command == "read-guest":
        if not re.fullmatch(r"[0-9a-f]{64}", args.sha):
            sys.exit("Not a replay id.")
        return show(args.sha[:12], guest.read(args.data, args.sha))

    store = Store(args.data / "tyr.db")
    saved = args.saved or importer.saved_dir()
    demos, logs, archive_dir = saved / "Demos", saved / "Logs", args.data / "replays"
    try:
        if args.command == "app":
            server.run(args.data, saved, window=not args.no_window, watch=not args.no_watch)
        elif args.command == "serve":
            server.exit_with_parent()
            server.serve(args.data, saved, args.port, watch=not args.no_watch)
        elif args.command == "import":
            check_saving(saved)
            count = 0
            for count, item in enumerate(importer.import_folder(store, demos, archive_dir), 1):
                show(*item)
            print(f"{count} new replay(s) imported.")
            print(f"{gamelog.import_logs(store, logs)} new match(es) found in the game's logs.")
        elif args.command == "watch":
            if args.tied:
                server.exit_with_parent()
            check_saving(saved)
            print(f"Watching {demos}. Press Ctrl+C to stop.")
            seen, seen_logs = {}, {}

            def starting(text, number, total):
                store.set_setting("activity", json.dumps({"text": text, "number": number, "total": total,
                                                          "since": datetime.now().isoformat(timespec="seconds")}))
            try:
                # Only replays that failed: reading every old match again takes over an hour and
                # holds up new ones. The `reprocess` command does it when it's wanted.
                for item in importer.reprocess(store, archive_dir, starting=starting, unread_only=True):
                    show(*item)
                woke = {}
                while True:
                    last_pass, asked = time.time(), None
                    try:
                        asked = store.setting("refresh_requested")
                        starting("Checking the game's log", 1, 1)
                        gamelog.import_logs(store, logs, seen_logs)  # quick, so before any decoding
                        # Copying is instant; decoding can wait until the game closes if asked.
                        running = importer.game_running()
                        decode = store.setting("pause_while_playing") != "1" or not running
                        settle = importer.LIVE_SETTLE_SECONDS if running else importer.SETTLE_SECONDS
                        for item in importer.import_folder(store, demos, archive_dir, settle=settle, seen=seen, starting=starting, decode=decode):
                            show(*item)
                        store.set_setting("activity", "" if decode else json.dumps({"text": "Waiting for Tyr to close before reading new replays", "paused": True}))
                        backup.maybe_backup(args.data / "tyr.db")
                    except Exception as error:  # nobody restarts this process, so never let it die
                        print(f"import pass failed: {type(error).__name__}: {error}", file=sys.stderr)
                        store.set_setting("activity", "")
                    store.set_setting("last_check", datetime.now().isoformat(timespec="seconds"))
                    finish_refresh(store, asked)
                    every = store.setting("check_every")
                    wait(store, demos, seen, woke, last_pass,
                         int(every) if every and every.isdigit() and 5 <= int(every) <= 600 else 10)
            finally:
                store.set_setting("activity", "")
        elif args.command == "history":
            history(store)
        elif args.command == "me":
            found = store.find_player(args.name)
            if len(found) != 1:
                sys.exit(f"Found {len(found)} players called {args.name!r}; need exactly one.")
            store.set_setting("me", found[0])
            print(f"Tracking {args.name}.")
        elif args.command == "coach":
            if args.next or args.match:
                everyone = coach.played(store.db, store.me())
                left = coach.waiting(store.db, store.me(), args.data)
                chosen = [g for g in everyone if g["label"] == args.match] if args.match else left[:args.next]
                if args.match and not chosen:
                    sys.exit(f"No match called {args.match}.")
                if args.save:
                    if not args.match:
                        sys.exit("Say which match with --match.")
                    try:
                        kept = coach.save_match(store.db, store.me(), args.data, args.match, server.coach_facts(store, chosen[0]["match_id"]), json.loads(args.save.read_text(encoding="utf-8")))
                    except (OSError, ValueError) as error:
                        sys.exit(str(error))
                    print(f"Kept {len(kept['notes'])} notes for {args.match}.")
                else:
                    print(f"{len(left)} of {len(everyone)} matches have no notes yet.")
                    for g in chosen:
                        print(f"\n== {g['label']}")
                        for fact in server.coach_facts(store, g["match_id"]):
                            print(f"{fact['id']} | {fact['text']}")
            elif args.save:
                try:
                    kept = coach.save(store.db, store.me(), args.data, json.loads(args.save.read_text(encoding="utf-8")))
                except (OSError, ValueError) as error:
                    sys.exit(str(error))
                print(f"Kept {len(kept['notes'])} notes from {kept['matches']} matches.")
            else:
                for fact in coach.facts(store.db, store.me()):
                    print(f"{fact['id']} | {fact['text']}")
        elif args.command == "reprocess":
            for item in importer.reprocess(store, archive_dir, args.all):
                show(*item)
    except KeyboardInterrupt:
        pass
    finally:
        store.close()


if __name__ == "__main__":
    main()
