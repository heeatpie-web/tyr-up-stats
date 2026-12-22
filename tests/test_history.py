import sqlite3
import unittest

from tyr_tracker import history


def database():
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.executescript("""CREATE TABLE matches (match_id TEXT, map TEXT, mode TEXT); CREATE TABLE match_players (match_id TEXT, name TEXT, steam_id TEXT, team INTEGER);
        CREATE TABLE match_extra (match_id TEXT, data TEXT); CREATE TABLE match_winner (match_id TEXT, winner INTEGER);
        CREATE TABLE sample_keys (id INTEGER PRIMARY KEY, match_id TEXT, name TEXT); CREATE TABLE match_samples (key INTEGER, t INTEGER, x INTEGER, y INTEGER, hp INTEGER);""")
    return db


def add(db, match_id, winner, team=0, where="Core", mode="Standard", t0=16.0):
    db.execute("INSERT INTO matches VALUES (?, ?, ?)", (match_id, where, mode))
    db.execute("INSERT INTO match_winner VALUES (?, ?)", (match_id, winner))
    db.execute("INSERT INTO match_extra VALUES (?, ?)", (match_id, '{"telemetry": {"clock": {"t0": %s}}}' % t0))
    for name, steam, side in (("me", "1", team), ("foe", "2", 1 - team)):
        db.execute("INSERT INTO match_players VALUES (?, ?, ?, ?)", (match_id, name, steam, side))
        key = db.execute("INSERT INTO sample_keys (match_id, name) VALUES (?, ?)", (match_id, name)).lastrowid
        db.executemany("INSERT INTO match_samples VALUES (?, ?, ?, ?, ?)", [(key, 0, 1000, 2000, 500), (key, 2, None, None, 500), (key, 4, 1000, 2000, 0)])


class Positions(unittest.TestCase):
    def test_only_like_games_with_a_result_count_and_never_the_match_itself(self):
        db = database()
        add(db, "this", 0)
        for i in range(3):
            add(db, f"w{i}", 0, t0=15.0)
            add(db, f"l{i}", 1)
        add(db, "side", 1, team=1)
        add(db, "map", 0, where="Divide")
        add(db, "mode", 0, mode="Ranked")
        add(db, "unknown", None)
        found = history.positions(db, "1", "this")
        self.assertEqual((found["wins"], found["losses"], len(found["games"])), (3, 3, 6))
        self.assertEqual(found["own"], [[0.0, 100, 200]])   # hidden and dead samples are left out, and so is the enemy
        self.assertEqual({g["tracks"][0][0] for g in found["games"] if g["won"]}, {1.0})   # lined up on the match clock

    def test_too_few_games_gives_counts_but_no_picture(self):
        db = database()
        add(db, "this", 0)
        add(db, "w", 0)
        found = history.positions(db, "1", "this")
        self.assertEqual((found["wins"], found["losses"], found["enough"], found["games"]), (1, 0, False, []))
        self.assertIsNone(history.positions(db, "99", "this"))


if __name__ == "__main__":
    unittest.main()
