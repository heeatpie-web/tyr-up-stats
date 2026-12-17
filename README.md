# Tyr Up Stats

A private, local stat tracker for [Tyr](https://store.steampowered.com/app/2445260).
It reads the replay files the game saves, so there's no screen capture, and it
never touches the running game. Nothing is uploaded.

**Status:** the replay importer and dashboard work. There's a dashboard, but no screen reading, build codes or full talent names yet.

## Use

Needs Python 3.10 or newer, nothing else. Run these from this folder:

```powershell
python -m tyr_tracker app
```

Or double-click `Tyr Up Stats.cmd`. The dashboard only answers to this PC.

| Command | What it does |
|---|---|
| `app` | Opens the dashboard, and imports new matches while it's open |
| `import` | Imports finished replays once |
| `watch` | Keeps importing while you play |
| `history` | Lists your matches |
| `me "Name"` | Sets which player is you, if it can't work it out |
| `reprocess` | Re-reads replays that failed or are out of date (`--all` for every one) |

**Replay saving must be on in Tyr.** The game keeps about ten replays and then
overwrites them, so leave `watch` running or run `import` often.

Your data is in `data/`: the database and a copy of every replay. Git ignores
it because replays contain other players' names and Steam IDs. Back it up yourself.

## Matches without a replay

Tyr's log files also list recent matches: map, your tank, length and wins. They
don't record losses, so the app only calls a loss when every ally died and
shows the rest as unknown. The game deletes old logs, so import regularly.

## Good to know

- A dash in `history` means the replay didn't record that stat. It isn't zero.
- A full match takes roughly 10-30 seconds to read.
- Talents and components are read for other players, but the game doesn't store
  the recording player's own build the same way, so yours is blank for now.
  Talent points are never shown.
- Health over time, movement and death positions are read for everyone the
  replay covers. Enemy movement can have gaps.

## Tests

```powershell
python -m unittest
```
