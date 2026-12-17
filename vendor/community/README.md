# Tyr replay data

Everything in here was decoded from `.replay` files that the game Tyr writes to
disk at the end of a match. There is no API behind it and no live feed. A
replay is an Unreal Engine network stream, a recording of the packets the
server sent, so none of this existed as a statistic until it was reconstructed.

938 matches, 14,984 player-games, 17 tanks, 6 maps, across four game builds.

A snapshot, built 2026-08-16, not a live mirror. Rebuild with
`python -m tools.build_dataset` to cut a fresh one.

## Files

| file | what it is |
| --- | --- |
| `matches.csv` | one row per match: when, where, how long, how it ended, kills, damage, health left on each side |
| `tanks.csv` | per tank, measured and published side by side |
| `maps.csv` | per map |
| `stats.json` | 88 aggregates, from engagement range to ability cast costs |
| `tyrhq_official.json` | the game's published numbers, copied by hand from tyrhq.com |

## Measured or published

Two independent sources, kept apart on purpose.

Anything named `published_*`, and everything in `tyrhq_official.json`, comes
from tyrhq.com. Everything else was measured from replays. They are never
merged, so a comparison between them is a real comparison rather than a number
agreeing with itself.

That comparison is worth making. Measured magazine reload lands on the
published figure for 10 of 17 tanks exactly, and 11 of 17 once both are rounded
to one decimal place. Ranger is the one that only agrees after rounding: 5.75
measured against a published 5.8.

The other six are all faster than the sheet, never slower, which is the part
worth noticing -- a measurement error would scatter in both directions. Deadeye
is the widest at 13.25 against a published 15.3, then Atlas at 11.5 against 13
and Ikarus at 5.5 against 7. Every figure is in `tanks.csv` unrounded, so the
columns can be compared however suits you.

## No players

There are no names, no Steam IDs and no rosters here, by choice. The site this
comes from lets a player mark themselves private, so publishing the raw match
files would hand out the exact thing that setting exists to prevent.

`tools/build_dataset.py` in the source repo scans every file against the full
list of known player names and for any 17-digit id, and fails the build rather
than writing a file that carries one.

`matches.csv` therefore has match-level totals and no per-player rows.

## What a replay does not record

Worth knowing before trusting a number that is not here.

- **Whether a shot penetrated.** Shots fired can be counted; hits cannot. So
  there is no accuracy figure, and penetration only appears as the published
  value.
- **Who dealt each point of damage.** The end-of-match broadcast carries the
  totals. Per-hit attribution was investigated and does not survive.
- **How the match ended, sometimes.** 61 of 938 have no ending signal. They are
  counted, and marked, rather than guessed at. The rest split 740 elimination
  to 137 capture.

## Some things in here

- Ranked matches are detected from a gameplay tag the replay carries, not
  assumed. Still only 3, now out of 938.
- Ability costs are published nowhere. They are measured from step-downs in the
  energy meter and cluster at 20, 25, 30 and 35.
- Kills happen close. The median is 81 m across 4,104 kills with a known
  range, and 811 of them land under 25 m, against a longest of 891 m.
  `stats.json` breaks it down per tank and into 25 m bands.
- Build 32825 carries a vehicle tag for an 18th tank, `Seeker`, which no
  recorded match has been played on.

## Licence

CC0. Do what you like with it.
