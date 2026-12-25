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
- `tyr_tracker/builds.py`: saved builds, which one was in use for a match, and
  replay loadouts that match no saved build (`/api/replay-builds`)
- `tyr_tracker/loadout.py`: your own build from the game effects sent when you spawn
- `tyr_tracker/points.py`: talent points from the stats a tank had against its base
- `tyr_tracker/history.py`, `web/history.js`: your team's positions in won and lost
  games. `match_samples` stores x and y in tenths of a metre, not centimetres.
  Positions didn't predict results (107 games), so the view must never call one right or wrong
- `tyr_tracker/guest.py`, `web/guest.js`: replays from other people. They live in
  `data/guest/` with their own database and never touch your stats
- `tyr_tracker/highlights.py`, `web/reel.js`, `web/views/summary.js`: your best moments of a sitting, the reel made
  from them, and the one-page summary offered once a sitting is over
- `tyr_tracker/casting.py`, `web/casting.js`: casts against what energy and cooldown allowed. Only the tanks in
  `CLEAR`, whose inferred casts matched the game's own cooldown tags; always show others in the same tank beside it
- `tyr_tracker/nextmatch.py`: the one thing to fix, offered right after a match (`#next-tip`, and the desktop notice)
- `tyr_tracker/web/webm.js`: video export (WebCodecs, exact frame times)
- `tyr_tracker/web/relief.js`, `relief-worker.js`: buildings, rocks and bushes in the 3D view,
  outlined from the map picture in a worker and kept in localStorage. Heights are guesses, and the page says so
- `tyr_tracker/web/penrule.js`: the armor rule: green goes through, yellow is 50-50, red bounces.
  Where yellow ends (`EVEN_UP_TO`) was measured from recorded shells, not published
- `tyr_tracker/web/film.js`: the film look, for exported clips only (extra work for every frame)
- `tyr_tracker/web/changelog.js`: what each version brought, shown once after an update. Write an
  entry for players whenever the version goes up; `tests/changelog.test.cjs` fails without one
- `server.HOME_PORT`: the page's settings live in localStorage, which belongs to its port
- Ranger ramps and Rook walls stay until the replay says they were destroyed; there is
  no limit on how many. A Helio can have two bubbles up at once
- `armormodel.deployed`: Ikarus as a jet and Arbalest on its legs, read from GameData's
  animation files. A mesh's `pivot` and `gun.at` are forward, right, up in metres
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
- Licences: `tyr_tracker/web/notices.txt` is made by `node tests/notices.cjs --write`. Run
  that after changing a dependency, the decoder or GameData. Credit Stoke Games on every clip.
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
- A replay holds your own route and, since extractor version 6, your own build
  (`loadout.py`): which talents (never their points), loadout components and shells.
  The game sends your loadout's game effects (`GE_*`) when you spawn; GameData's
  `effectBindings` with `Gameplay.Event.LoadoutApplied` say which part owns each. Only
  effects first seen within 1 s of your first avatar link count, only your tank's tree,
  keystones are dropped (the keystone comes from `Keystonetalenttag`), and an effect
  shared by two of your talents that nothing else explains makes the talents unknown.
  Component effects seen later can be anyone's: they count only if the matched build has
  them. 22 of the 54 saved builds have a talent with no loadout effect, so a replay can
  never match them exactly. `builds.saved` puts a match on a build from, in order: HUD
  reads, the one saved build with exactly the replay's non-keystone talents and keystone
  (shells and components only to break a tie), the build in use, then the main talent
  when exactly one of your own loadout builds for that tank has it. A known replay talent
  set that disagrees with the build in use counts as `skipped`.
- Other replay data (`detail.add_extras`, stored in `match_extra` as JSON and
  `match_players.damage_taken`): every player's shells (`AmmunitionTagContainer` on the
  PlayerState: packed slot count, per changed slot handle = slot + 1, inner handle, bit
  size 17, flag bit + packed tag; slot 0, the standard shell, is never sent), kept in
  `build_parts` as kind `shell` (left out of part win rates); running Damage,
  DamageTaken, Blocked, AssistDamage, Destroyed per player from the `StatTags` RPC on
  `BP_PlayerRecord_C` (a stat never sent is 0 once any were; finals equal the
  scoreboard, and fill it when a replay has none, but the Battles page wins there);
  each team's tanks still in play from `TeamTags` `Gameplay.Score.PlayerCount` on
  `TyrTeamPublicInfo` (a removed entry means 0; it also drops when a player leaves);
  and the time `CurrentMatchPhase` became 3, when the countdown ends. Both RPCs are
  tag-stack changes: 1 bit, 4 x 32 bits (two keys, removed count, changed count),
  removed ids, then per entry a 32-bit id and the entry, whose packed tag sits 72 bits
  before its end with its 32-bit value 32 bits after the tag starts.
- `extract._fast` speeds decoding about 1.8 times: it stubs the decoder's own movement
  reading during `decode()` only (it is put back before `detail` reads movement) and
  caches `class_key`. Output was checked byte for byte on three replays. Tyr sometimes
  writes a short second replay of a match; the importer records it as read without
  decoding when the match is already saved from a larger file.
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
- Run `python -m unittest`, every `tests/*.test.cjs`, `node tests/notices.cjs` and `node tests/e2e.cjs` before committing. HUD reading (`electron/hudreader.cjs`) matches the game's own icons in five measured HUD boxes; never commit real game screenshots as test data. After a Tyr patch, also import a
  fresh replay and compare it with the in-game scoreboard.

## Before every release

Other people install this from the public page, on PCs that look nothing like this one. Do every step for every version, on the final code. If one fails, fix it and start again. In the report, name any step that was skipped or could not be checked; never call it checked.

1. **Tests.** All of the ones above, and `E2E_FRESH=1 node tests/e2e.cjs`: a new user with no replays, builds or player set. Read the exit code, not only the `ok` lines. A test that fails once and passes the next time has a cause; find it.
2. **Not only this user's data.** For what changed, check: no replays at all, one match, a few hundred, and a long list of new replays still being read (pages must open meanwhile); a player with no saved builds; a match without a result, without a recorder or from an older extractor version; a tank or map the app doesn't know. Missing values show as "–", never as 0, `null` or `NaN`.
3. **Not only this PC.** Nothing may need Python, Git, this folder, drive `N:`, a certain Windows user name or an English Windows. Paths can hold spaces and letters such as é; Tyr can be on another drive. Look at changed pages in a small window (1100 x 700) as well as a large one. The 3D view and clip export need a plain message where the graphics card can't do them. Everything but updates and community numbers works offline.
4. **Updating keeps everything.** Start the new code on a copy of a database from the version before: same matches, builds and settings, and no long re-read unless the changelog says so.
5. **Clips.** If the map, export, sound or pictures changed: export one, play the file from start to end, and check the length, size, sound, names setting and the Stoke Games credit.
6. **Nothing private.** Read the whole staged diff. No names or IDs of players, user names, email addresses, absolute paths, tokens, replays, databases or screenshots.
7. **Words.** The changelog entry says what a player will notice, in plain words, and admits what was wrong before. The three version numbers match (`package.json`, `package-lock.json` twice, `tyr_tracker/__init__.py`).
8. **Ask the user**, unless they already told you to publish this version. Then push `main`, wait for CI to pass, and only then push the tag.
9. **The published file, not the local one.** Download `latest.yml` and the installer from the public release, compare the SHA-512, back up `data/tyr.db`, install, and check the version, the number of matches and the changed pages. Then run `node tests/packaged.cjs "<path of the installed exe>"`: a new user and a copy of the real data, without Python or Git. That is what everybody else gets.
10. **If it is broken for others**, tell the user at once and offer a fixed version with a higher number. Never replace the files of a version that is already out.

## Personal feedback

When the user asks for feedback on their matches: run `python -m tyr_tracker coach` (it only reads), give the lines to small agents in slices, and have them
reply with a JSON list of notes: `title`, `text`, `try`, `tone` (`good`, `work` or `watch`) and `cites` (fact ids). Read every note against its facts, drop weak or
generic ones, then `python -m tyr_tracker coach --save notes.json`. For notes match by match, follow `.claude/skills/coach/SKILL.md` (`/coach 5`); only when the user asks. It refuses a number that isn't in a cited fact, and any player name or id. The notes show on the
Insights page and live in `data/coach/`, which is never committed.
