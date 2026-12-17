import tempfile
import unittest
from pathlib import Path

from tyr_tracker import analytics
from tyr_tracker.gamelog import import_logs, read_log
from tyr_tracker.store import Store

ID = "80d49b2c-0a1e-49da-8c8d-a3069766d5{:02}"


def game(number, *events, pawn="SlowZone", end="/Game/Maps/MainMenu.MainMenu"):
    text = [f"LogWorld: Bringing World /TyrMapCore/Maps/Map_Core_V2.Map_Core_V2 up for play (max tick rate 60)",
            f"LogTyrProgression: X::OnRep_MatchDetailsId: MatchDetailsId = {ID.format(number)}, bCreated = true",
            "LogTyr: Match phase changed from ETyrMatchPhase::WaitingToStart to ETyrMatchPhase::IntroSequence",
            f"LogTyr: [IntroSequence][Client][Pawn=BP_{pawn}_C_21] Intro sequence starting with Controller=PC",
            "LogTyr: Match phase changed from ETyrMatchPhase::PreMatchCountdown to ETyrMatchPhase::InProgress",
            *events, *([f"LogWorld: Bringing World {end} up for play"] if end else [])]
    return [f"[2026.12.12-{number:02}.00.{i:02}:000][  1]{line}\n" for i, line in enumerate(text)]


WIN = "LogBlueprintUserMessages: [BP_GameInstanceBase_C_1] OnWin"
ALIVE = "LogBlueprintUserMessages: [Default__GC_OnDeathAlly_Static_C] NumAlive: {}"


class GameLog(unittest.TestCase):
    def results(self, lines, **kw):
        return [m["result"] for m in read_log(lines, **kw)]

    def test_only_certain_results_are_claimed(self):
        self.assertEqual(self.results(game(1, ALIVE.format(5), WIN) + game(2, ALIVE.format(1), ALIVE.format(0))
                                      + game(3, ALIVE.format(1)) + game(4)), ["win", "loss", None, None])

    def test_map_tank_and_duration(self):
        match, = read_log(game(1, WIN))
        self.assertEqual((match["map"], match["tank"], match["duration_s"], match["match_id"]),
                         ("Core", "Slow", 2, ID.format(1)))

    def test_running_match_waits_until_it_ends(self):
        self.assertEqual(self.results(game(1, WIN, end=None)), [])
        self.assertEqual(self.results(game(1, WIN, end=None), finished=True), ["win"])

    def test_import_is_repeatable_and_unknowns_widen_the_rate(self):
        with tempfile.TemporaryDirectory() as temp:
            folder, store = Path(temp), Store(Path(temp) / "t.db")
            (folder / "Tyr.log").write_text("".join(game(1, WIN) + game(2) + game(3, ALIVE.format(0))), encoding="utf-8")
            self.assertEqual([import_logs(store, folder), import_logs(store, folder)], [3, 0])
            total = analytics.overview(store.db, "1")["total"]
            store.close()
        self.assertEqual((total["wins"], total["losses"], total["unknown"], total["rate"]), (1, 1, 1, None))
        self.assertAlmostEqual(total["high"], 2 / 3)


if __name__ == "__main__":
    unittest.main()
