import calendar
import json
import tempfile
import unittest
from pathlib import Path

from tyr_tracker import analytics, gamelog
from tyr_tracker.gamelog import import_logs, read_xp, result_from_xp, xp_deltas
from tyr_tracker.store import Store

ID = "80d49b2c-0a1e-49da-8c8d-a3069766d5{:02}"
ME, MATE, CLAN = "fakeuser-111", "fakemate-777", "fakeclan-999"
MATE_XP, MATE_END = 987654, 1700000000


def stamp(clock):  # "HH.MM.SS" on the fake day, as the log writes it
    return f"[2026.12.12-{clock}:000][  1]"


def epoch(clock):
    h, m, s = map(int, clock.split("."))
    return calendar.timegm((2026, 12, 12, h, m, s))


def head(who="1"):
    return [stamp("00.00.00") + f"LogTyrOnlineServices: Player login Completed - System:STEAM, NewStatus:LoggedIn, NewId:7656000000000000{who}, ErrorIfAny:\n",
            stamp("00.00.01") + f"LogTyrOnlineServices: Loaded 3 account flags for user {ME}\n"]


def clan(clock, xp, played, end, week="2026-W51", extra=""):
    body = {"type": "clan-progress-update", "clanId": CLAN, "week": week, "progress": {"clan_id": CLAN, "week": week, "members": {
        ME: {"weekly_xp": str(xp), "last_match_at": str(end), "matches_played": played, "milestones_claimed": 0},
        MATE: {"weekly_xp": str(MATE_XP), "last_match_at": str(MATE_END), "matches_played": 99, "milestones_claimed": 0}}}}
    return stamp(clock) + f"LogTyr: TyrClanSubsystem: Received clan message: {json.dumps(body)}{extra}\n"


def game(number, *events, who="1"):
    text = [f"LogTyrOnlineServices: Player login Completed - System:STEAM, NewStatus:LoggedIn, NewId:7656000000000000{who}, ErrorIfAny:",
            "LogWorld: Bringing World /TyrMapCore/Maps/Map_Core_V2.Map_Core_V2 up for play (max tick rate 60)",
            f"LogTyrProgression: X::OnRep_MatchDetailsId: MatchDetailsId = {ID.format(number)}, bCreated = true",
            "LogTyr: Match phase changed from ETyrMatchPhase::WaitingToStart to ETyrMatchPhase::IntroSequence",
            "LogTyr: [IntroSequence][Client][Pawn=BP_SlowZone_C_21] Intro sequence starting with Controller=PC",
            "LogTyr: Match phase changed from ETyrMatchPhase::PreMatchCountdown to ETyrMatchPhase::InProgress",
            *events, "LogWorld: Bringing World /Game/Maps/MainMenu.MainMenu up for play"]
    return [f"[2026.12.12-{number:02}.00.{i:02}:000][  1]{line}\n" for i, line in enumerate(text)]


EARLY = "LogBlueprintUserMessages: [BP_GameInstanceBase_C_1] EarlyOut"
DROP = "LogNet: Connection failed; returning to Entry"


def claim_lines(number, gain, trap=True):
    clock = f"{number:02}.30"
    return [stamp(clock + ".00") + "LogTyrProgression: UTyrPlayerMatchSubsystem::TryClaimLastMatchXP: bHasLastMatchInHistory = success\n",
            stamp(clock + ".00") + f"LogTemp: HandleInventoryUpdate: Currency 'ECurrencyType::Soft' updated to {1000000 + gain} (was 1000000)\n",
            stamp(clock + ".01") + f"LogTyrProgression: X::HandleClaimMatchesResponse: Found last match details for '{ID.format(number)}', setting Hasbeenclaimed = true\n",
            *([stamp(clock + ".02") + f"LogTemp: HandleInventoryUpdate: Currency 'ECurrencyType::Soft' updated to {1002000 + gain} (was {1000000 + gain})\n"] if trap else [])]


class Rules(unittest.TestCase):
    def test_bands_and_tolerance(self):
        self.assertEqual(result_from_xp(1430, 1000, 1), "win")
        self.assertEqual(result_from_xp(1100, 1000, 1), "loss")
        self.assertEqual(result_from_xp(1432, 1000, 1), None)   # off by 2: not exact
        self.assertEqual(result_from_xp(1435, 1000, 6), "win")  # soft-currency claim rounds to 10
        self.assertEqual(result_from_xp(1265, 1000, 1), None)   # neither band: a patch changed the rule
        self.assertEqual(result_from_xp(10, 20, 1), None)       # too little damage to tell
        self.assertEqual(result_from_xp(None, 1000, 1), None)

    def test_both_bands_fitting_is_unknown(self):
        self.assertIsNone(result_from_xp(38, 30, 6))  # round(1.1*30) = 33, round(1.43*30) = 43: both within 6
        self.assertEqual(result_from_xp(33, 30, 1), "loss")

    def test_replay_cut_short_gives_a_lower_bound(self):
        self.assertEqual(result_from_xp(2652, 1950, 1, exact=False), "loss")  # a win would need 2789 or more
        self.assertIsNone(result_from_xp(2652, 1950, 1, exact=True))
        self.assertEqual(result_from_xp(2789, 1950, 1, exact=False), "win")
        self.assertIsNone(result_from_xp(2900, 1950, 1, exact=False))        # more than a win needs: the score grew

    def test_clan_deltas_need_one_more_match_in_the_same_week(self):
        snap = lambda xp, n, end, week="W51": {"xp": xp, "n": n, "end": end, "week": week}
        got = xp_deltas([snap(100, 3, 10), snap(100, 3, 10), snap(250, 4, 20), snap(250, 4, 20), snap(400, 6, 40),
                         snap(50, 1, 50, "W52"), snap(90, 2, 60, "W52")])
        self.assertEqual([x for x, _ in got], [150, 40])  # a missed push (3 -> 6) and the new week give nothing


class FromLogs(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.folder, self.store = Path(self.temp.name), Store(Path(self.temp.name) / "t.db")
        first = (head() + [clan("00.59.00", 5000, 10, epoch("00.00.00")),
                           clan("01.10.00", 6430, 11, epoch("01.09.30"), extra=""),
                           clan("01.11.00", 6430, 11, epoch("01.09.30")),  # the same push again
                           clan("01.12.00", 6430, 11, epoch("01.09.30"), extra=' "ticket": "x"'),  # never parsed
                           clan("02.10.00", 6980, 12, epoch("02.09.20"))]
                 + game(1, EARLY) + game(2, EARLY) + game(3, DROP, EARLY) + game(4, EARLY) + claim_lines(4, 33))
        # the server pushes the leaver's XP and then the game reports it was still running
        second = head() + [clan("03.02.00", 8300, 13, epoch("03.01.30")), stamp("03.05.00") + "LogTyrProgression: UTyrPlayerMatchSubsystem::HandleLastMatchDetailsResponse: LastMatchDetails.Matchstatus = 0, bShouldWaitForMatchComplete = failure, bLastMatchIsCompleted = failure\n"]
        (self.folder / "Tyr-backup-1.log").write_text("".join(first), encoding="utf-8")
        (self.folder / "Tyr.log").write_text("".join(second), encoding="utf-8")

    def tearDown(self):
        self.store.close()
        self.temp.cleanup()

    def battles(self, number, damage, assist, result=None):
        with self.store.db:
            self.store.db.execute("INSERT OR REPLACE INTO battles VALUES (?,?,?,?,?,0,0,0)", (ID.format(number), "76560000000000001", result, damage, assist))

    def rows(self):
        return {r["match_id"][-2:]: dict(r) for r in self.store.db.execute("SELECT * FROM match_xp")}

    def test_events_hold_only_your_own_numbers(self):
        events = list(read_xp((self.folder / "Tyr-backup-1.log").read_text(encoding="utf-8").splitlines(True)))
        text = json.dumps(events, default=str)
        for secret in (ME, MATE, CLAN, str(MATE_XP), str(MATE_END)):
            self.assertNotIn(secret, text)
        self.assertEqual([d["xp"] for _, k, d in events if k == "clan_me"], [5000, 6430, 6430, 6980])  # the ticket line is skipped
        self.assertEqual([d for _, k, d in events if k == "xp_claim"], [{"steam_id": "76560000000000001", "match_id": ID.format(4), "xp10": 33}])

    def test_results_follow_the_xp_once_the_damage_is_known(self):
        import_logs(self.store, self.folder)
        self.assertTrue(all(r["xp_result"] is None for r in self.rows().values()))  # xp known, no damage yet
        self.assertEqual(self.rows()["01"]["xp"], 1430)
        for number, damage, assist in ((1, 800, 200), (2, 400, 100), (3, 1000, 200), (4, 250, 50)):
            self.battles(number, damage, assist)
        self.assertEqual(import_logs(self.store, self.folder), 0)  # nothing new in the logs: only the XP is worked out again
        rows = self.rows()
        self.assertEqual([(rows[k]["xp"], rows[k]["xp_source"], rows[k]["xp_result"]) for k in ("01", "02", "03", "04")],
                         [(1430, "clan", "win"), (550, "clan", "loss"), (1320, "clan", "loss"), (330, "claim", "loss")])
        self.assertEqual({k: r["left_early"] for k, r in rows.items()}, {"01": 0, "02": 0, "03": 1, "04": 0})
        self.assertEqual(rows["03"]["server_end_at"], __import__("datetime").datetime.fromtimestamp(epoch("03.01.30")).isoformat())

    def test_known_results_come_first_and_a_conflict_is_flagged(self):
        import_logs(self.store, self.folder)
        self.battles(1, 800, 200)
        self.battles(2, 400, 100, result="win")  # the Battles page says win; XP says loss
        import_logs(self.store, self.folder)
        rows = self.rows()
        self.assertEqual((rows["02"]["xp_result"], rows["02"]["conflict"]), ("loss", 1))
        self.assertEqual(rows["01"]["conflict"], 0)

    def test_log_wins_over_xp_and_xp_fills_the_gaps_in_the_view(self):
        import_logs(self.store, self.folder)
        self.battles(3, 1000, 200)
        db = self.store.db
        with db:  # a replay that stopped before the scoreboard: no winner
            db.execute("INSERT INTO replays (sha256, archive_path) VALUES ('s3', 'x')")
            db.execute("INSERT INTO matches (match_id, replay_sha256, started_at, duration_s, status, warnings) VALUES (?,?,?,?,?,?)",
                       (ID.format(3), "s3", "2026-12-12T03:00:05", 2, "no_scoreboard", "[]"))
            db.execute("INSERT INTO match_players (match_id, name, steam_id, team, damage, assist) VALUES (?,?,?,?,?,?)",
                       (ID.format(3), "Fake", "76560000000000001", 0, 600, 100))
        winner = lambda: db.execute("SELECT winner FROM match_winner WHERE match_id = ?", (ID.format(3),)).fetchone()[0]
        self.assertIsNone(winner())
        import_logs(self.store, self.folder)
        self.assertEqual(winner(), 1)  # you were team 0 and lost
        self.assertEqual(analytics.result(db, "76560000000000001", ID.format(3)), "loss")
        self.assertIn("Result from your XP: 1,320 XP = 1.10 x 1,200 damage + assist", analytics.result_note(db, "76560000000000001", ID.format(3)))
        self.assertIn("83 s after you left", analytics.result_note(db, "76560000000000001", ID.format(3)))
        self.assertIs(analytics.my_games(db, "76560000000000001")[0]["left"], True)

    def test_a_replay_that_stopped_early_only_bounds_the_score(self):
        import_logs(self.store, self.folder)
        db = self.store.db
        with db:
            db.execute("INSERT INTO replays (sha256, archive_path) VALUES ('s3', 'x')")
            db.execute("INSERT INTO matches (match_id, replay_sha256, started_at, duration_s, status, warnings) VALUES (?,?,?,?,?,?)",
                       (ID.format(3), "s3", "2026-12-12T03:00:05", 2, "no_scoreboard", "[]"))
            db.execute("INSERT INTO match_players (match_id, name, steam_id, team, damage, assist) VALUES (?,?,?,?,?,?)",
                       (ID.format(3), "Fake", "76560000000000001", 0, 900, 100))  # at least 1,000; a win needs 1,430
        import_logs(self.store, self.folder)
        self.assertEqual((self.rows()["03"]["xp_result"], self.rows()["03"]["score_exact"]), ("loss", 0))

    def test_nothing_private_reaches_the_database(self):
        import_logs(self.store, self.folder)
        dump = ""
        for (name,) in self.store.db.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall():
            dump += repr(self.store.db.execute(f"SELECT * FROM {name}").fetchall() and [tuple(r) for r in self.store.db.execute(f"SELECT * FROM {name}")])
        for secret in (ME, MATE, CLAN, str(MATE_XP), str(MATE_END), "ticket"):
            self.assertNotIn(secret, dump)
        self.assertIn("clan_me", dump)

    def test_a_second_account_is_read_with_its_own_clan_id(self):
        lines = head("1") + [clan("01.10.00", 100, 1, epoch("01.09.00"))] + head("2")[:1] + [clan("01.20.00", 200, 2, epoch("01.19.00"))]
        found = [(d["steam_id"][-1:], d["xp"]) for _, k, d in read_xp(lines) if k == "clan_me"]
        self.assertEqual(found, [("1", 100)])  # the second account's clan user ID isn't known until it is read again
