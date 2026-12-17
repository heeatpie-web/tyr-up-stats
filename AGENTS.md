# Instructions for AI agents

Read `README.md` first. Background, decisions and research are in **MemPalace**,
wing `tyr-tracker` (rooms: `decisions`, `technical-specs`, `data-sources`,
`progress`). Search it before researching something again, and save new findings
there. The related Wildgate app is wing `wildgate-stat-tracker`.

## Layout

- `tyr_tracker/extract.py`: one replay -> a plain dict
- `tyr_tracker/detail.py`: builds, health, movement, death positions
- `tyr_tracker/tags.py`, `tanks.py`: tag numbers -> names
- `tyr_tracker/importer.py`: finds, archives and imports replays
- `tyr_tracker/store.py`: SQLite
- `tyr_tracker/gamelog.py`: matches from Tyr's log files, for when no replay exists
- `tyr_tracker/analytics.py`: every statistic the dashboard shows
- `tyr_tracker/server.py`, `web/`: local dashboard, no dependencies or build step
- `vendor/tyr_replay/`: third-party decoder (MIT). Don't edit it.

## Rules

- Never compute a win rate from known results alone. Log wins are always known
  but most losses aren't, so that would be far too high. Show the range.
- Tyr's logs contain session tokens. Don't copy, commit or print whole log lines.
- This folder was called `N:\Tyr Tracker` until 2026-12-16. Never store absolute
  paths; the archive is found by SHA-256 inside `data/replays`.
- The game's own data files are encrypted. Don't decrypt them; Stoke Games
  publishes the data at https://github.com/StokeGames/GameData (own licence).
- **Don't use the decoder's own `tank` field.** It is wrong on newer game
  versions. Use the tag table inside each replay, as `tags.py` does.
- Never guess. Unknown values are `None`, and suspicious data gets a warning.
- Archive a replay before decoding it. Never write to Tyr's folders.
- Raise `EXTRACTOR_VERSION` when `extract.py` output changes.
- Never commit `data/`, replays, databases, screenshots or secrets.
- No GitHub remote exists. Ask the user before creating one or pushing.
- Run `python -m unittest` before committing. After a Tyr patch, also import a
  fresh replay and compare it with the in-game scoreboard.
