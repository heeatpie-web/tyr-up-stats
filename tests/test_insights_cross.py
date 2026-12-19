import tempfile
import unittest
from pathlib import Path

from tyr_tracker import coaching, insights, tips
from tyr_tracker.store import Store

ME = "76561190000000001"


def rows(ally, dealt_per_step, start=0, end=200, died=None, ability_at=(), hit_at=()):
    """Fake samples every 2 s: (t, x, y, hp, dealt, taken, spotted, fired, ability, ally)."""
    out, dealt, taken = [], 0, 0
    for t in range(start, (died if died is not None else end) + 1, 2):
        dealt += dealt_per_step if t > start else 0
        taken += 50 if t in hit_at else 0
        out.append((t, 0, 0, 1000, dealt, taken, 1 if t % 10 == 0 else 0, 0, 1 if t in ability_at else 0, ally))
    return out


def player(name, team, tank, steam=None):
    return {"name": name, "steam_id": steam, "clan": None, "team": team, "party_id": None, "tank": tank, "main_talent": None,
            "kills": 0, "damage": 0, "blocked": 0, "assist": 0, "damage_taken": 0}


def save(store, i, winner, status="complete", me_ally=150):
    """Team 1 is yours. A Helio teammate and a Helio enemy each match: winners stay close
    to a teammate and deal damage early, losers drift away and deal little."""
    mate_won = winner == 1
    samples = {
        "You": rows(me_ally, 10),
        "Mate": rows(30 if mate_won else 200, 40 if mate_won else 5),
        "Buddy": rows(30, 20),
        "Foe": rows(None, 5 if mate_won else 40),
    }
    match = {"match_id": f"m{i}", "started_at": f"2026-12-{1 + i // 4:02d}T1{i % 4}:00:00", "duration_s": 200.0, "game_version": 1,
             "map": "Core", "mode": "Standard", "winning_team": winner if status == "complete" else None, "status": status, "warnings": [],
             "players": [player("You", 1, "Slow", ME), player("Mate", 1, "Slow"), player("Buddy", 1, "Drone"), player("Foe", 0, "Slow")],
             "deaths": [], "phase_start": 0.0, "recorder": "You", "samples": samples}
    store.save_match(f"s{i}", "p", 1, match)


class Metrics(unittest.TestCase):
    def test_one_player_game(self):
        m = insights.player_metrics(rows(30, 20, died=60, ability_at=(20, 40), hit_at=(18,)), 0, 61)
        self.assertEqual(m["near_share"], 1.0)
        self.assertEqual(m["ally_m"], 30)
        self.assertEqual(m["first_damage_s"], 2)
        self.assertEqual(m["dpm_early"], 600)  # 20 every 2 s
        self.assertIsNone(m["dpm_mid"])
        self.assertTrue(m["died_early"])
        self.assertEqual(m["died_state"], "close")
        self.assertEqual(m["react_share"], (1, 2))  # the use at 20 s followed the hit at 18 s

    def test_enemy_side_has_no_position_figures(self):
        m = insights.player_metrics(rows(30, 20), 0, None, full_side=False)
        self.assertEqual((m["near_share"], m["spotted_share"], m["react_share"]), (None, None, None))
        self.assertIsNotNone(m["dpm_early"])

    def test_a_replay_that_stopped_early_leaves_died_early_unknown(self):
        self.assertIsNone(insights.player_metrics(rows(30, 20, end=60), 0, None)["died_early"])


class Cross(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Store(Path(temp.name) / "t.db")
        self.addCleanup(self.store.close)
        insights._cross_cache.clear()

    def fill(self, n=12):
        for i in range(n):
            save(self.store, i, 1 if i % 2 else 0)

    def test_winners_against_losers_and_you(self):
        self.fill()
        x = insights.cross_match(self.store.db, ME)
        near = next(m for m in x["overall"] if m["key"] == "near_share")
        self.assertTrue(near["shown"])
        self.assertEqual(near["winners"]["mid"], 1.0)
        # Losers: the Helio teammate in lost matches (far) and Buddy (close); both sides 12 games.
        self.assertEqual((near["winners"]["n"], near["losers"]["n"]), (12, 12))
        self.assertEqual((near["you"]["n"], near["you"]["mid"]), (12, 0.0))
        self.assertEqual(x["your_games"], 12)
        self.assertNotIn("You", {r["name"] for r in insights._others(insights.cross_rows(self.store.db), ME)})
        early = next(m for m in x["overall"] if m["key"] == "dpm_early")
        self.assertGreater(early["winners"]["mid"], early["losers"]["mid"])

    def test_tank_figures_fall_back_from_map_to_tank(self):
        self.fill()
        found = {m["key"]: m for m in insights.tank_compare(self.store.db, ME, "Slow", "Core")}
        self.assertEqual(found["dpm_early"]["scope"], "Helio on Core")
        self.assertEqual(found["dpm_early"]["winners"]["n"], 12)  # 6 teammates and 6 enemies who won
        self.assertTrue(found["dpm_early"]["thin"])
        self.assertEqual((found["near_share"]["winners"]["n"], found["near_share"]["losers"]["n"]), (6, 6))  # teammates only

    def test_too_few_games_show_nothing(self):
        self.fill(4)  # 4 Helio player-games a side, and 4 teammates a side
        self.assertEqual(insights.tank_compare(self.store.db, ME, "Slow"), [])
        near = next(m for m in insights.cross_match(self.store.db, ME)["overall"] if m["key"] == "near_share")
        self.assertFalse(near["shown"])

    def test_unknown_results_are_left_out_of_both_sides(self):
        self.fill()
        before = next(m for m in insights.cross_match(self.store.db, ME)["overall"] if m["key"] == "dpm_early")
        save(self.store, 99, None, status="no_scoreboard")
        after = next(m for m in insights.cross_match(self.store.db, ME)["overall"] if m["key"] == "dpm_early")
        self.assertEqual((before["winners"]["n"], before["losers"]["n"]), (after["winners"]["n"], after["losers"]["n"]))
        self.assertEqual(after["you"]["n"], 13)

    def test_tips_carry_numbers_and_the_leave_nudge(self):
        self.fill()
        for i in range(3):
            save(self.store, 50 + i, None, status="no_scoreboard")
        found = tips.dynamic(self.store.db, ME, "Slow")
        leave = next(t for t in found if t["kind"] == "leave")
        self.assertIn("3 of your 15 replays stopped before the scoreboard", leave["text"])
        self.assertIn("3 of those have no result", leave["text"])
        early = next(t for t in found if t["kind"] == "dpm_early")
        self.assertIn("middle half of 12", early["text"])
        self.assertIn("You on Helio", early["text"])

    def test_no_tip_when_you_already_match_the_winners(self):
        for i in range(12):
            save(self.store, i, 1 if i % 2 else 0, me_ally=30)
        self.assertFalse([t for t in tips.dynamic(self.store.db, ME) if t["kind"] == "near_share"])

    def test_one_match_against_the_winners(self):
        self.fill()
        found = coaching.match_compare(self.store.db, ME, "m3")
        self.assertEqual(found["tank"], "Helio")
        row = next(r for r in found["rows"] if r["key"] == "dpm_early")
        self.assertEqual(row["side"], "below")  # 300 a minute against the winners' 1,200
        self.assertIsNone(coaching.match_compare(self.store.db, "nobody", "m3"))


if __name__ == "__main__":
    unittest.main()
