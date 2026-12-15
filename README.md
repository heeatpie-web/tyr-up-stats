# Tyr Tracker

A private, local stat tracker for [Tyr](https://store.steampowered.com/app/2445260).
It reads the replay files the game saves, so there's no screen capture, and it
never touches the running game. Nothing is uploaded.

**Status:** the replay importer works from the command line. There's no app window yet.

## Use

Needs Python 3.10 or newer, nothing else. Run these from this folder:

```powershell
python -m tyr_tracker watch
```

| Command | What it does |
|---|---|
| `import` | Imports finished replays once |
| `watch` | Keeps importing while you play |
| `history` | Lists your matches |
| `me "Name"` | Sets which player is you, if it can't work it out |
| `reprocess` | Re-reads replays that failed or are out of date (`--all` for every one) |

**Replay saving must be on in Tyr.** The game keeps about ten replays and then
overwrites them, so leave `watch` running or run `import` often.

Your data is in `data/`: the database and a copy of every replay. Git ignores
it because replays contain other players' names and Steam IDs. Back it up yourself.

## Good to know

- A dash in `history` means the replay didn't record that stat. It isn't zero.
- A full match takes roughly 10-30 seconds to read.
- Full talent lists and components aren't read yet, only the main talent.

## Tests

```powershell
python -m unittest
```
