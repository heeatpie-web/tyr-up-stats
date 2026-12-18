# Instructions for AI agents

Read `README.md` first. Then check `data/feedback/`: each folder is a problem or idea the user typed into the app's Feedback box (`message.md`, and `screenshot.png` of the app at that moment). Work on them, then move each handled folder to `data/feedback/done/`. Background, decisions and research are in **MemPalace**,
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
- `tyr_tracker/analytics.py`: every statistic the dashboard shows. `match()` caches
  reviews per match, player, replay and winner.
- `tyr_tracker/review.py`: one match's hits, contacts, fights and lessons
- `tyr_tracker/insights.py`: patterns across matches (streaks, tilt, sessions, habits)
- `tyr_tracker/briefing.py`: map briefings (tank and build pick, positions, deaths)
  and the per-match square and phase breakdown
- `tyr_tracker/tips.py`: how to play each tank, keyed by codename (`Slow` is Helio),
  reworded from public Discord build posts. No names or quotes, ever.
- `tyr_tracker/server.py`, `web/`: local dashboard, no dependencies or build step
- `tyr_tracker/buildcode.py`: reads and writes Tyr's `TYR01_` codes
- `tyr_tracker/builds.py`: saved builds, and which one was in use for a match
- `tyr_tracker/gamedata.py`: official names, talent trees and images
- `electron/`: desktop shell only (window, tray, startup, updates). It starts the
  Python backend, reads its port from stdout, and ends it by closing stdin. HUD
  matching runs in a utility process (`hudworker.cjs`) so the window never freezes.
- `backend.py`, `tyr-backend.spec`: how PyInstaller packages that backend
- `vendor/tyr_replay/`: third-party decoder (MIT). Don't edit it.
- `vendor/GameData/`: submodule, own licence. Keep it unmodified with its LICENSE.
- `vendor/community/`: CC0 win rates from other players' matches

## Rules

- Never compute a win rate from known results alone. The log
  records most wins (it missed 2 of 20 checked) but few losses, so that would be
  far too high. Show the range.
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
- The public remote is https://github.com/heeatpie-web/tyr-up-stats. The installed
  app updates from its releases. Pushing a tag like `v0.3.1` builds and publishes
  one (`.github/workflows/release.yml`). Ask the user before doing that.
- Keep the version the same in `package.json` and `tyr_tracker/__init__.py`.
- `MAP_FIT` in `server.py` was measured in the game. To measure a new map (Expanse
  can't be picked in Custom Games yet),
  open it in a private Custom Game, screenshot the minimap, and fit the zone icons to
  the `BP_*Zone_C` `ReplicatedMovement` positions in that match's replay (in metres).
- A replay does hold your own route (since always) but never your own build, only your
  main talent. uilds.saved puts a match on a build from, in order: HUD reads, the build
  in use (set by "I'm using this" or by exporting it in Tyr), then the main talent when
  exactly one of your own loadout builds for that tank has it.
- Game version 41548 renamed `AbilitySystemComponent` to `TyrAbilitySystemComponent`,
  which hides the player-to-tank links from the decoder. `detail.repair_links` reads
  them. Check that function first when a patch makes routes or killers disappear.
- `battles` holds results read by hand from Tyr's Battles page (last 20 matches only).
  Its columns, left to right on that page: damage, assist (heart), blocked (shield),
  kills, XP. In Tyr, mouse clicks on the menu tabs are ignored; Q and E switch tabs.
- Use the `match_winner` view, not `matches.winning_team`, for who won: a replay that
  stops before the scoreboard has no winner, and the view falls back to your result
  from the Battles page or the log.
- A replay can disappear only if it's never read. The importer copies first, then
  reads every archived copy without a `replays` row on each pass. A locked database
  (`sqlite3.OperationalError`) writes nothing so the next pass retries; other save
  errors are recorded as failures.
- Run `python -m unittest`, `node tests/hudreader.test.cjs` and `node tests/e2e.cjs` before committing. HUD reading (`electron/hudreader.cjs`) matches the game's own icons in five measured HUD boxes; never commit real game screenshots as test data. After a Tyr patch, also import a
  fresh replay and compare it with the in-game scoreboard.
