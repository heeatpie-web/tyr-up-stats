import tempfile
import unittest
from pathlib import Path

from tyr_tracker import analytics
from tyr_tracker.gamelog import import_logs, read_log
from tyr_tracker.store import Store

ID = "80d49b2c-0a1e-49da-8c8d-a3069766d5{:02}"


def game(number, *events, pawn="SlowZone", who="1", end="/Game/Maps/MainMenu.MainMenu"):
    text = [f"LogTyrOnlineServices: Player login Completed - System:STEAM, NewStatus:LoggedIn, NewId:7656000000000000{who}, ErrorIfAny:",
            f"LogWorld: Bringing World /TyrMapCore/Maps/Map_Core_V2.Map_Core_V2 up for play (max tick rate 60)",
            f"LogTyrProgression: X::OnRep_MatchDetailsId: MatchDetailsId = {ID.format(number)}, bCreated = true",
            "LogTyr: Match phase changed from ETyrMatchPhase::WaitingToStart to ETyrMatchPhase::IntroSequence",
            f"LogTyr: [IntroSequence][Client][Pawn=BP_{pawn}_C_21] Intro sequence starting with Controller=PC",
            "LogTyr: Match phase changed from ETyrMatchPhase::PreMatchCountdown to ETyrMatchPhase::InProgress",
            *events, f"LogNet: UChannel::Close: UniqueId: STEAM:Player {who} [0x0A], Channels: 6",
            *([f"LogWorld: Bringing World {end} up for play"] if end else [])]
    return [f"[2026.12.12-{number:02}.00.{i:02}:000][  1]{line}\n" for i, line in enumerate(text)]


WIN = "LogBlueprintUserMessages: [BP_GameInstanceBase_C_1] OnWin"
ALIVE = "LogBlueprintUserMessages: [Default__GC_OnDeathAlly_Static_C] NumAlive: {}"
EARLY = "LogBlueprintUserMessages: [BP_GameInstanceBase_C_1] EarlyOut"
BACK = "LogNet: Browse: ClientTravelInternal received: URL='MainMenu' extra"
DROP = "LogNet: Connection failed; returning to Entry"


def claim(number):
    return [f"[2026.12.12-{number:02}.30.00:000][  1]LogTyrProgression: X::HandleClaimMatchesResponse: Found last match details for '{ID.format(number)}', setting Hasbeenclaimed = true\n"]


class GameLog(unittest.TestCase):
    def results(self, lines, **kw):
        return [m["result"] for m in read_log(lines, **kw)]

    def test_only_certain_results_are_claimed(self):
        self.assertEqual(self.results(game(1, ALIVE.format(5), WIN) + game(2, ALIVE.format(1), ALIVE.format(0))
                                      + game(3, ALIVE.format(1)) + game(4)), ["win", "loss", None, None])

    def test_each_account_only_gets_its_own_matches(self):
        with tempfile.TemporaryDirectory() as temp:
            folder, store = Path(temp), Store(Path(temp) / "t.db")
            (folder / "Tyr.log").write_text("".join(game(1, WIN) + game(2, WIN, who="2") + game(3, who="2")), encoding="utf-8")
            import_logs(store, folder)
            found = {p["name"]: (p["local"], p["games"], analytics.overview(store.db, p["steam_id"])["total"]["games"])
                     for p in store.people()}
            latest = store.name_of(store.me())
            store.close()
        self.assertEqual(found, {"Player 1": (True, 1, 1), "Player 2": (True, 2, 2)})
        self.assertEqual(latest, "Player 2")

    def test_map_tank_and_duration(self):
        match, = read_log(game(1, WIN))
        self.assertEqual((match["map"], match["tank"], match["duration_s"], match["match_id"]),
                         ("Core", "Slow", 1, ID.format(1)))  # ends at the result, not the menu

    def test_early_out_is_a_loss_only_when_the_match_really_finished(self):
        self.assertEqual(self.results(game(1, EARLY, BACK) + game(2, EARLY) + claim(2) + game(3, DROP, EARLY) + claim(3) + game(4, EARLY), finished=True),
                         ["loss", "loss", None, None])
        dropped = list(read_log(game(1, DROP, EARLY), finished=True))[0]
        self.assertTrue(dropped["left"])

    def test_custom_games_are_marked(self):
        lines = game(1, WIN)
        lines[2] = lines[2].replace("bCreated = true", "bCreatedViaMatchmaking = false")
        self.assertTrue(list(read_log(lines))[0]["custom"])
        self.assertFalse(list(read_log(game(2, WIN)))[0]["custom"])

    def test_running_match_waits_until_it_ends(self):
        self.assertEqual(self.results(game(1, WIN, end=None)), [])
        self.assertEqual(self.results(game(1, WIN, end=None), finished=True), ["win"])

    def test_import_is_repeatable_and_unknowns_widen_the_rate(self):
        with tempfile.TemporaryDirectory() as temp:
            folder, store = Path(temp), Store(Path(temp) / "t.db")
            (folder / "Tyr.log").write_text("".join(game(1, WIN) + game(2) + game(3, ALIVE.format(0))), encoding="utf-8")
            self.assertEqual([import_logs(store, folder), import_logs(store, folder)], [3, 0])
            total = analytics.overview(store.db, store.me())["total"]
            store.close()
        self.assertEqual((total["wins"], total["losses"], total["unknown"], total["rate"]), (1, 1, 1, None))
        self.assertAlmostEqual(total["high"], 2 / 3)


if __name__ == "__main__":
    unittest.main()


class ProgressTest(unittest.TestCase):
    def test_keeps_numbers_and_never_ids(self):
        lines = [
            "[2026.12.12-21.16.54:626][ 56]LogTyr: Found leaderboard score for user 11111111-2222-3333-4444-555555555555 on Services-Leaderboard-Queue-Solo: Rank 193, Score 1193.00, Tier Services.Leaderboard.Tier.Fourteen",
            '[2026.12.12-21.24.14:665][615]LogTyr: HandlingRankingUpdates: Processing ranking update: { "userId":"secret", "updates": [ { "ratingUpdate": { "UserId": "secret2", "OldMmr": 1193, "NewMmr": 1172, "MmrChange": -21, "NewTier": "Fourteen", "OldRank": 194, "NewRank": 194, "SeasonBestMMR": 1193 }, "matchId": "402F7180-117D-44A3-B938-54DA89FAE628" } ] }',
            "[2026.12.13-04.01.53:500][391]LogTyr: HandleTrackableUpdate: Gameplay.Vehicle.Seeker (Gameplay-Vehicle-Seeker-Progression) L7->L12 XP 10000/11000 (snapshot=active)",
        ]
        from tyr_tracker import gamelog
        found = list(gamelog.read_progress(lines))
        self.assertEqual([kind for _, kind, _ in found], ["rank", "mmr", "tank_xp"])
        self.assertEqual(found[0][2], {"queue": "Solo", "rank": 193, "score": 1193, "tier": "Fourteen"})
        self.assertEqual(found[1][2]["change"], -21)
        self.assertEqual(found[1][2]["match_id"], "402f7180-117d-44a3-b938-54da89fae628")
        self.assertEqual(found[2][2]["level"], 12)
        self.assertNotIn("secret", repr(found))
        self.assertNotIn("11111111", repr(found))
