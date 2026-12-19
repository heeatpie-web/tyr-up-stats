"""Unit tests for the plain-English match narrative report."""
import unittest

from tyr_tracker import narrative


def _flat(z, end=300):
    """Orientation samples every 0.5 s at a constant height, like the real recording."""
    return [[i * 0.5, 0, 0, z, 0] for i in range(int(end / 0.5) + 1)]


def _base_match(**overrides):
    m = {
        "match_id": "m-1",
        "map": "Scorch",
        "mode": None,
        "duration_s": 300,
        "status": "complete",
        "result": "win",
        "result_note": None,
        "winning_team": 0,
        "players": [
            {"name": "Me", "team": 0, "me": True, "tank": "Helio", "damage": 2400, "blocked": 900, "assist": 700, "damage_taken": 1100, "kills": 2},
            {"name": "Ally1", "team": 0, "me": False, "tank": "Tricera", "damage": 1800, "blocked": 1200, "assist": 200, "damage_taken": 1400, "kills": 1},
            {"name": "Foe1", "team": 1, "me": False, "tank": "Fuse", "damage": 1200, "blocked": 200, "assist": 100, "damage_taken": 2000, "kills": 0},
            {"name": "Foe2", "team": 1, "me": False, "tank": "Maul", "damage": 300, "blocked": 0, "assist": 0, "damage_taken": 1800, "kills": 0},
        ],
        "deaths": [
            {"t": 65, "killer": "Me", "victim": "Foe2"},
            {"t": 210, "killer": "Ally1", "victim": "Foe1"},
        ],
        "breakdown": {
            "thirds": [
                {"dealt": 900, "taken": 300},
                {"dealt": 800, "taken": 500},
                {"dealt": 700, "taken": 300},
            ]
        },
        "review": {
            "me": {"died": False, "alive": 300, "travelled_m": 640, "ally_gap_m": 52},
            "fights": [
                {"start": 50, "end": 85, "square": "D4", "killed": 2, "lost": 0, "dealt": 2800, "taken": 900},
            ],
            "hits": [
                {"t": 55, "source": "Me", "from": [100, 200], "victim": "Foe1", "amount": 400},
                {"t": 60, "source": "Me", "from": [100, 200], "victim": "Foe2", "amount": 400},
                {"t": 70, "source": "Me", "from": [100, 200], "victim": "Foe1", "amount": 400},
                {"t": 80, "source": "Me", "from": [100, 200], "victim": "Foe1", "amount": 400},
            ],
        },
        "telemetry": {
            "orientations": {
                "Me": _flat(25.0),
                "Foe1": _flat(12.0),
                "Foe2": _flat(14.0),
            },
            "zones": [{"t": 40, "kind": "ammo"}, {"t": 120, "kind": "heal"}],
            "capture": [{"team": 0, "max_points": 60}],
            "blocked_events": [52.0, 74.5],
            "disconnects": [],
            "cues": {
                "fires": [[54.8, "Me"], [59.8, "Me"]],
                "component_triggers": {"Me": {"DriftSparker": 3}},
            },
            "spotting": {
                "players": {"Me": {"spots": 1, "damage_assist": 500, "assisted_damage": 500, "zone_assist": 200}}
            },
        },
    }
    m.update(overrides)
    return m


class NarrativeTests(unittest.TestCase):
    def test_win_report_uses_source_not_from_coords_and_plain_english(self):
        rep = narrative.build(_base_match(), ["Keep angling your front armor."])
        self.assertIn("Victory on Scorch in 5:00", rep["headline"])
        self.assertGreater(rep["word_count"], 250)
        titles = [s["title"] for s in rep["sections"]]
        self.assertEqual(titles, [
            "Why the match ended this way",
            "Your match in focus",
            "Standout good plays",
            "Costly mistakes & bad plays",
            "Turning points & key fights",
            "How to improve next match",
        ])
        blob = " ".join(
            [rep["headline"]]
            + [p for s in rep["sections"] for p in s.get("paragraphs", ())]
            + [i["text"] for s in rep["sections"] for i in s.get("items", ())]
            + [t for s in rep["sections"] for t in s.get("tips", ())]
        )
        self.assertIn("1 enemy", blob)
        self.assertNotIn("1 enemies", blob)
        self.assertNotIn("Δz", blob)
        self.assertIn("height difference +13.0 m", blob)
        self.assertIn("high ground 4 times", blob)
        self.assertIn("Drift Sparker (3×)", blob)
        self.assertIn("200 assist from supply zone captures", blob)
        self.assertIn("Keep angling your front armor.", blob)
        self.assertIn("2 bounced or blocked shots", blob)

    def test_loss_early_isolated_death_and_heavy_disadvantage(self):
        m = _base_match(
            result="loss",
            winning_team=1,
            players=[
                {"name": "Me", "team": 0, "me": True, "tank": "Helio", "damage": 200, "blocked": 0, "assist": 0, "damage_taken": 1600, "kills": 0},
                {"name": "Ally1", "team": 0, "me": False, "tank": "Alecto", "damage": 1400, "blocked": 0, "assist": 0, "damage_taken": 1000, "kills": 0},
                {"name": "Foe1", "team": 1, "me": False, "tank": "Tricera", "damage": 1800, "blocked": 900, "assist": 200, "damage_taken": 900, "kills": 1},
                {"name": "Foe2", "team": 1, "me": False, "tank": "Fortis", "damage": 1500, "blocked": 800, "assist": 100, "damage_taken": 700, "kills": 1},
            ],
            deaths=[{"t": 70, "killer": "Foe1", "victim": "Me"}],
        )
        m["review"]["me"] = {
            "died": True, "alive": 70, "killer": "Foe1", "travelled_m": 400,
            "ally_gap_m": 80, "ally_gap_at_death_m": 210, "first_hit": 65,
            "lasted_after_first_hit": 5.0, "taken_by": [("Tricera", 1200)],
        }
        m["telemetry"]["disconnects"] = [
            {"player": "Ally1", "t": 120, "alive": True},
            {"player": "Foe2", "t": 299, "alive": False},
        ]
        m["telemetry"]["orientations"] = {
            "Me": _flat(10.0),
            "Foe1": _flat(22.0),
            "Foe2": _flat(22.0),
        }
        rep = narrative.build(m)
        self.assertIn("Defeat on Scorch", rep["headline"])
        bad_text = " ".join(i["text"] for i in rep["sections"][3]["items"])
        tips_text = " ".join(rep["sections"][5]["tips"])
        self.assertIn("early at 1:10", bad_text)
        self.assertIn("210 m from your nearest teammate", bad_text)
        self.assertIn("5.0 s between your first hit", bad_text)
        self.assertIn("uphill (4 hits from low ground", bad_text)
        self.assertIn("Ally1 (Alecto)", " ".join(i["who"] for i in rep["sections"][3]["items"]))
        self.assertNotIn("Foe2 (Fortis)", " ".join(i["who"] for i in rep["sections"][3]["items"]))
        self.assertIn("fewer Heavy tanks", tips_text)

    def test_partial_replay_and_none_damage_skipped(self):
        m = _base_match(
            status="no_scoreboard",
            result=None,
            winning_team=None,
            duration_s=95,
            players=[
                {"name": "Me", "team": 0, "me": True, "tank": "Maul", "damage": None, "blocked": None, "assist": None, "damage_taken": None, "kills": 0},
                {"name": "Foe1", "team": 1, "me": False, "tank": "Ark", "damage": None, "blocked": None, "assist": None, "damage_taken": None, "kills": 0},
            ],
            deaths=[{"t": 90, "killer": None, "victim": "Me"}],
        )
        m["review"]["hits"] = [{"t": 60, "source": "Me", "victim": "Foe1", "amount": 200}]
        rep = narrative.build(m)
        self.assertIn("Unfinished match", rep["headline"])
        bad_text = " ".join(i["text"] for i in rep["sections"][3]["items"])
        self.assertNotIn("0 damage dealt", bad_text)
        self.assertNotIn("0 spotting assist", bad_text)

    def test_empty_match_safe(self):
        rep = narrative.build({})
        self.assertTrue(rep["headline"])
        self.assertEqual(len(rep["sections"]), 6)
        self.assertTrue(rep["sections"][5]["tips"])

    def test_single_uphill_hit_not_flagged(self):
        m = _base_match()
        m["telemetry"]["orientations"] = {
            "Me": _flat(10.0),
            "Foe1": _flat(10.5),
            "Foe2": _flat(16.0),
        }
        rep = narrative.build(m)
        bad_text = " ".join(i["text"] for i in rep["sections"][3]["items"])
        self.assertNotIn("shooting uphill", bad_text)


def _text(rep):
    return " ".join(
        [rep["headline"]]
        + [p for s in rep["sections"] for p in s.get("paragraphs", ())]
        + [i["text"] for s in rep["sections"] for i in s.get("items", ())]
        + [t for s in rep["sections"] for t in s.get("tips", ())]
    )


class NarrativeEdgeTests(unittest.TestCase):
    def test_unknown_result_never_inferred_from_tanks_alive(self):
        m = _base_match(status="no_scoreboard", result=None, winning_team=None, duration_s=200)
        # Every enemy is dead and every ally alive, which must still not read as a win.
        m["deaths"] = [{"t": 60, "killer": "Me", "victim": "Foe1"}, {"t": 90, "killer": "Me", "victim": "Foe2"}]
        rep = narrative.build(m)
        self.assertTrue(rep["headline"].startswith("Unfinished match"))
        self.assertIn("not known", rep["headline"])
        blob = _text(rep)
        self.assertNotIn("Victory", blob)
        self.assertNotIn("Defeat", blob)
        self.assertNotIn("ended in a win", blob)
        self.assertNotIn("you won", blob)

    def test_result_comes_from_result_field_not_raw_winning_team(self):
        m = _base_match(result="loss", winning_team=0)  # the match_winner view said loss
        self.assertTrue(narrative.build(m)["headline"].startswith("Defeat"))
        m = _base_match(result=None, winning_team=0)  # unknown stays unknown
        self.assertTrue(narrative.build(m)["headline"].startswith("Match on "))
        self.assertIn("not recorded", narrative.build(m)["headline"])

    def test_stopped_replay_with_known_result_says_so(self):
        m = _base_match(status="no_scoreboard", result="win", duration_s=120)
        rep = narrative.build(m)
        self.assertIn("replay ended early", rep["headline"])
        self.assertNotIn("survived the full", _text(rep))
        self.assertNotIn("entire match", _text(rep))

    def test_disconnect_only_counts_for_live_mid_match_players(self):
        m = _base_match()
        m["telemetry"]["disconnects"] = [
            {"player": "Ally1", "t": 0.5, "alive": True},      # start-of-replay artefact
            {"player": "Foe1", "t": 100.0, "alive": False},    # already dead
            {"player": "Foe2", "t": 295.0, "alive": True},     # match is ending anyway
            {"player": "Nobody", "t": 100.0, "alive": True},   # not in the lobby
            {"player": "Ally1", "t": 150.0},                   # alive unknown
        ]
        self.assertNotIn("dropping off", _text(narrative.build(m)))
        m["telemetry"]["disconnects"].append({"player": "Foe2", "t": 150.0, "alive": True})
        blob = _text(narrative.build(m))
        self.assertIn("1 player dropping off while still alive mid-match (Foe2 (Maul))", blob)
        self.assertIn("Logged as disconnected while still alive at 2:30", blob)

    def test_hit_source_is_name_and_unknown_or_flying_hits_are_skipped(self):
        m = _base_match()
        m["players"].append({"name": "Jet", "team": 1, "me": False, "tank": "Ikarus", "damage": 100, "blocked": 0, "assist": 0, "damage_taken": 0, "kills": 0})
        m["telemetry"]["orientations"]["Jet"] = _flat(90.0)
        m["review"]["hits"] = [
            {"t": 55, "source": "Me", "from": [5, 5], "victim": "Jet", "amount": 100},   # at a flyer
            {"t": 60, "source": None, "from": None, "victim": "Foe1", "amount": 100},    # unknown attacker
            {"t": 61, "source": [5, 5], "victim": "Foe1", "amount": 100},                # coordinates, not a name
            {"t": 62, "source": "Me", "from": [1, 2], "victim": "Foe1", "amount": 100},  # the only usable hit
        ]
        v = narrative._vertical_summary(m, "Me", {p["name"]: p for p in m["players"]})
        self.assertEqual((v["n"], v["high"]), (1, 1))
        self.assertEqual(v["biggest"][1:3], ("Me", "Foe1"))
        self.assertEqual(v["air_on"], 1)  # the hit on the flyer is kept, counted as into the air

    def test_jumps_count_as_airborne_not_high_ground(self):
        m = _base_match()
        jump = _flat(12.0)
        for row in jump:  # a 2 s jump from 12 m ground up to 20 m around t=60
            if 59.0 <= row[0] <= 61.0:
                row[3] = 20.0
        m["telemetry"]["orientations"]["Me"] = jump
        m["review"]["hits"] = [
            {"t": 60, "source": "Me", "victim": "Foe1", "amount": 300},  # mid-jump
            {"t": 90, "source": "Me", "victim": "Foe1", "amount": 300},  # back on level ground
        ]
        v = narrative._vertical_summary(m, "Me", {p["name"]: p for p in m["players"]})
        self.assertEqual((v["air"], v["n"], v["level"], v["high"]), (1, 1, 1, 0))
        slope = [[i * 0.5, 0, 0, 40.0 - i * 0.5 * 2.5, 0] for i in range(601)]  # steady 2.5 m/s descent
        self.assertFalse(narrative._airborne(slope, 60, 40.0 - 60 * 2.5, "Helio"))
        blob = " ".join(str(x) for x in narrative.build(m, {}).values()) if isinstance(narrative.build(m, {}), dict) else str(narrative.build(m, {}))
        self.assertIn("1 while you were airborne", blob)

    def test_orientation_gap_means_no_height(self):
        self.assertIsNone(narrative._orient_at([[0, 0, 0, 5.0, 0], [100, 0, 0, 9.0, 0]], 50))
        self.assertEqual(narrative._orient_at([[0, 0, 0, 5.0, 0], [100, 0, 0, 9.0, 0]], 99.5), 9.0)
        self.assertIsNone(narrative._orient_at([], 1))
        self.assertIsNone(narrative._orient_at([[1, 0, 0, None, 0]], 1))

    def test_enemy_early_death_is_not_your_mistake_and_singular_phrasing(self):
        m = _base_match()
        m["players"][3]["damage"] = 10
        m["players"][2]["damage"] = 1500
        m["deaths"] = [{"t": 30, "killer": "Me", "victim": "Foe2"}]
        rep = narrative.build(m)
        self.assertNotIn("Foe2", " ".join(i["who"] for i in rep["sections"][3]["items"]))
        self.assertIn("with 1 enemy destroyed", _text(rep))
        self.assertIn("taking down 0 of your tanks", _text(rep))
        m["deaths"].append({"t": 40, "killer": "Foe1", "victim": "Ally1"})
        self.assertIn("taking down 1 of your tanks.", _text(narrative.build(m)))

    def test_unknown_victim_not_counted_as_enemy_death(self):
        m = _base_match(deaths=[{"t": 30, "killer": "Me", "victim": "Ghost"}])
        self.assertIn("with 0 enemies destroyed", _text(narrative.build(m)))

    def test_none_stats_are_not_printed_as_zero(self):
        m = _base_match()
        for p in m["players"]:
            p.update(damage=None, kills=None, blocked=None, assist=None)
        blob = _text(narrative.build(m))
        self.assertIn("your final stats were not recorded", blob)
        self.assertNotIn("0 damage", blob)
        self.assertNotIn("0 kill", blob)

    def test_no_marked_player_gives_neutral_report(self):
        m = _base_match(result=None, winning_team=1)
        for p in m["players"]:
            p["me"] = False
        rep = narrative.build(m)
        self.assertIn("no win or loss is given", rep["headline"])
        self.assertEqual(len(rep["sections"]), 6)
        self.assertIn("team 2 won", _text(rep))
        self.assertNotIn("your team", _text(rep).lower().replace("your match in focus", ""))

    def test_no_invented_causes(self):
        blob = _text(narrative.build(_base_match()))
        for phrase in ("clearest statistical driver", "consistently won", "leaned toward winning teams"):
            self.assertNotIn(phrase, blob)

    def test_complete_match_with_unknown_winner_not_labeled_unfinished(self):
        rep = narrative.build(_base_match(status="complete", result=None, winning_team=None))
        self.assertFalse(rep["headline"].startswith("Unfinished match"))
        self.assertIn("winner was not recorded", _text(rep))

    def test_stopped_match_skips_low_output_and_zero_assist_critiques(self):
        m = _base_match(status="no_scoreboard", result=None, winning_team=None, duration_s=180.0)
        m["players"][0].update(damage=50, assist=0, damage_taken=900)
        bad_txt = " ".join(i["text"] for i in narrative.build(m)["sections"][3]["items"])
        self.assertNotIn("0 spotting assist", bad_txt)
        self.assertNotIn("Output lagged", bad_txt)


if __name__ == "__main__":
    unittest.main()
