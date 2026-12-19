# Tyr Up Stats

A private, local stat tracker for [Tyr](https://store.steampowered.com/app/2445260).
It reads the replay files the game saves, so there's no screen capture, and it
never touches the running game. Nothing is uploaded.

**Status:** the desktop app, importers, dashboard, build codes and local HUD/Battles/scoreboard OCR work. Not done: direct TyrStats upload/sync.

## Desktop app

Download the newest `Tyr-Up-Stats-Setup` file from
[Releases](https://github.com/heeatpie-web/tyr-up-stats/releases/latest) and run it.
It isn't signed, so Windows may warn about it. Later versions install through
Settings, under updates.

To run it from the code instead, get the code with its game data: `git clone --recurse-submodules` (or run
`git submodule update --init` afterwards; images need Git LFS). Then:

```powershell
npm install
npm start
```

Closing the window leaves it importing in the tray. Settings has the active
player, color themes, starting with Windows, the data folder and updates.

`npm run dist` builds the installer into `dist/`. It needs a `.venv` with
PyInstaller.
An installed copy keeps its data in its own folder. To use this folder's `data/`,
choose "Use another data folder" in Settings.

## Command line

Needs Python 3.10 or newer, nothing else. `python -m tyr_tracker app` opens the
same dashboard without Electron. It only answers to this PC.

| Command | What it does |
|---|---|
| `app` | Opens the dashboard, and imports new matches while it's open |
| `import` | Imports finished replays once |
| `watch` | Keeps importing while you play |
| `history` | Lists your matches |
| `me "Name"` | Sets which player is you, if it can't work it out |
| `reprocess` | Re-reads replays that failed or are out of date (`--all` for every one) |

**Replay saving must be on in Tyr's settings.** Unless it's set to Unlimited, the
game overwrites old replays, so leave the app running or run `import` often.

Your data is in `data/`: the database and a copy of every replay. Git ignores
it because replays contain other players' names and Steam IDs. Back it up yourself.

## Matches without a replay

Tyr's log files also list recent matches: map, your tank, length and most wins.
They don't record losses, so the app only calls a loss when every ally died and
shows the rest as unknown. The game deletes old logs, so import regularly.

## Heatmaps

The Heatmaps page shows where you, your team and enemies died or spent time, and
counts your deaths and time per square of Tyr's own minimap. Maps without a measured
minimap position say so. Few matches make a weak pattern, and the page says that too.

## Your builds

Tyr keeps your builds online, so there's no file to import. Press Export in Tyr and
paste the code on the Builds page, or turn on "Save builds I export" in Settings to
have exported codes saved for you. That option is off at first because it checks the
clipboard; it ignores everything except Tyr build codes.

## Good to know

- A dash in `history` means the replay didn't record that stat. It isn't zero.
- A full match takes roughly 10-30 seconds to read.
- Talents and components are read for other players, but the game doesn't store
  the recording player's own build the same way. Save your build on the Builds
  page and mark it as in use; later matches on that tank count toward it.
- Health over time, movement and death positions are read for everyone the
  replay covers. Enemy movement can have gaps.

## Tests

```powershell
python -m unittest
node tests/e2e.cjs
```

The second drives the real desktop app on a copy of your database. Give it the
path of a packaged exe to test that. `tests/update.cjs` explains how to test updating.

## Credits

Game data and images: [Stoke Games' GameData](https://github.com/StokeGames/GameData),
under its own licence. Stoke Games doesn't make or endorse this app. Replay decoder
and community data: see `vendor/`.
