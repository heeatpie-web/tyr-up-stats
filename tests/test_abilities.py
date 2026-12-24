import json
import unittest

from tyr_tracker import abilities, server
from tyr_tracker.store import Store


def _cue_log(events):
    """Build compact cue_log dict from [(t, player, tag), ...]."""
    players, tags, ev = [], [], []
    for t, who, tag in events:
        if who not in players:
            players.append(who)
        if tag not in tags:
            tags.append(tag)
        ev.append([t, players.index(who), tags.index(tag)])
    return {"players": players, "tags": tags, "ev": ev}


class SiegeBonusTest(unittest.TestCase):
    def test_each_hit_makes_the_next_siege_shot_stronger_with_siege_amplification(self):
        shot = lambda t, how: {"ammo": "Siege", "by": "Me", "target": "Foe", "outcome": how, "damage": 400, "dist_m": 100.0, "end": t}
        shots = [shot(10, "hit"), shot(20, "deflect"), shot(30, "hit"), shot(40, "miss")]
        bonus = lambda keystone: [e["bonus"] for e in abilities._siege_summary({"players": [{"name": "Me", "tank": "Arbalest", "keystone": keystone}]}, [], shots)[0]["events"]]
        self.assertEqual(bonus("Siege Amplification"), [30, 35, 35, 40])
        self.assertEqual(bonus("Crippling Impact"), [30, 30, 30, 30])


class AbilityImpactTests(unittest.TestCase):
    def test_siege_shot_counts_cues_damage_bounces_and_misses(self):
        match = {
            "duration_s": 200,
            "players": [
                {"name": "Me", "me": True, "team": 0, "tank": "Arbalest", "health": [[0, 1500]]},
                {"name": "Foe", "me": False, "team": 1, "tank": "Heavy", "health": [[0, 2000], [10.0, 2000], [10.6, 1450]]},
            ],
            "deaths": [],
            "review": {"hits": [{"t": 10.5, "source": "Me", "victim": "Foe", "amount": 550}]},
            "telemetry": {
                "cue_log": _cue_log([
                    (8.0, "Me", "CommanderAbilities.SiegeMode.Windup"),
                    (8.5, "Me", "CommanderAbilities.SiegeMode.ShellBoost"),
                    (10.0, "Me", "CommanderAbilities.SiegeMode.Cancel"),
                    (20.0, "Me", "CommanderAbilities.SiegeMode.Windup"),
                    (22.0, "Me", "CommanderAbilities.SiegeMode.Cancel"),
                ]),
            },
        }
        classified = [
            {"ammo": "Siege", "by": "Me", "target": "Foe", "outcome": "hit", "damage": 550, "dist_m": 180.0, "end": 10.5, "panel": "Hull front"},
            {"ammo": "Siege", "by": "Me", "target": "Foe", "outcome": "hit", "damage": 0, "dist_m": 150.0, "end": 10.3, "panel": "Turret front"},
            {"ammo": "Siege", "by": "Me", "target": "Foe", "outcome": "deflect", "damage": 0, "dist_m": 210.0, "end": 22.4, "panel": "Turret front"},
            {"ammo": "Siege", "by": "Me", "target": None, "outcome": "miss", "damage": 0, "dist_m": 240.0, "end": 30.0, "panel": None},
            {"ammo": "Standard", "by": "Me", "target": "Foe", "outcome": "hit", "damage": 200, "dist_m": 100.0, "end": 40.0, "panel": "Hull side"},
        ]
        res = abilities.summarize_match(match, classified=classified)
        self.assertIsNotNone(res)
        self.assertEqual(len(res["siege"]), 1)
        row = res["siege"][0]
        self.assertTrue(row["me"])
        self.assertEqual(row["windups"], 2)
        self.assertEqual(row["boosts"], 1)
        self.assertEqual(row["cancels"], 2)
        self.assertEqual(row["shots"], 4)
        self.assertEqual((row["hits"], row["bounces"], row["misses"]), (2, 1, 1))
        # Second hit falls back to HP drop (2000 -> 1450 = 550)
        self.assertEqual(row["total_damage"], 1100)
        self.assertEqual(row["max_hit"], 550)
        self.assertEqual(row["avg_damage"], 550)
        self.assertEqual(row["avg_dist_m"], 195.0)
        self.assertEqual(row["events"][0]["panel"], "Turret front")

    def test_mines_proximity_skips_shell_damage_and_respects_arm_time(self):
        foe_track = [[float(t), 1000.0, 0.0] for t in range(0, 62, 2)]
        match = {
            "duration_s": 200,
            "players": [
                {"name": "Fort", "me": True, "team": 0, "tank": "Fortis", "track": [[float(t), 0.0, 0.0] for t in range(0, 62, 2)], "health": [[0, 1500]]},
                {"name": "Foe", "me": False, "team": 1, "tank": "Scout", "track": foe_track, "health": [[0, 1000]]},
                {"name": "Ally", "me": False, "team": 0, "tank": "Scout", "track": foe_track, "health": [[0, 1000]]},
            ],
            "deaths": [],
            "review": {
                "hits": [
                    # Too early (within 0.5 s arm window) -> ignored
                    {"t": 10.2, "source": None, "victim": "Foe", "amount": 120},
                    # Explained by a shell hit -> ignored
                    {"t": 15.0, "source": "Fort", "victim": "Foe", "amount": 250},
                    # Friendly tank -> ignored
                    {"t": 16.0, "source": None, "victim": "Ally", "amount": 150},
                    # Valid mine hit with track break cue -> credited
                    {"t": 20.0, "source": None, "victim": "Foe", "amount": 180},
                ]
            },
            "telemetry": {
                "cue_log": _cue_log([
                    (10.0, "Fort", "CommanderAbilities.Minefield.Cast"),
                    (20.1, "Foe", "Module.Track.Destruct"),
                ]),
                "mines": [
                    {"t": 10.0, "x": 1100.0, "y": 0.0, "z": 0.0, "owner": "Fort", "team": 0},
                ],
            },
        }
        classified = [
            {"ammo": "Standard", "by": "Fort", "target": "Foe", "outcome": "hit", "damage": 250, "dist_m": 10.0, "end": 15.0},
        ]
        res = abilities.summarize_match(match, classified=classified)
        self.assertEqual(len(res["mines"]), 1)
        row = res["mines"][0]
        self.assertEqual(row["casts"], 1)
        self.assertEqual(row["deployed"], 1)
        self.assertEqual(row["est_hits"], 1)
        self.assertEqual(row["track_breaks"], 1)
        self.assertEqual(row["est_damage"], 180)
        self.assertEqual(row["events"][0]["dist_m"], 1.0)
        self.assertTrue(row["events"][0]["track_break"])

    def test_mine_only_counts_when_enemy_track_drives_over_it(self):
        # Foe drives along y=0 at 10 m/s, sampled once a second (x in cm).
        foe_track = [[float(t), 1000.0 * t, 0.0] for t in range(0, 31)]
        base = {
            "duration_s": 100,
            "players": [
                {"name": "Fort", "me": True, "team": 0, "tank": "Fortis", "track": [[float(t), 0.0, 5000.0] for t in range(0, 31)], "health": [[0, 1500]]},
                {"name": "Foe", "me": False, "team": 1, "tank": "Scout", "track": foe_track, "health": [[0, 1000]]},
            ],
            "deaths": [],
            "review": {"hits": [{"t": 10.5, "source": None, "victim": "Foe", "amount": 90}]},
        }

        def run(mine_x, mine_y):
            m = dict(base, telemetry={
                "cue_log": _cue_log([(2.0, "Fort", "CommanderAbilities.Minefield.Cast")]),
                "mines": [{"t": 2.0, "x": mine_x, "y": mine_y, "owner": "Fort", "team": 0}],
            })
            return abilities.summarize_match(m, classified=[])["mines"][0]

        # Mine 6 m beside the road: within the old 12 m proximity, but the tank never drives over it.
        self.assertEqual(run(10500.0, 600.0)["est_hits"], 0)
        # Mine on the road, crossed between two 1 s samples (tick at 10.5 s, crossing at 10.2 s).
        on = run(10200.0, 100.0)
        self.assertEqual(on["est_hits"], 1)
        self.assertEqual(on["est_damage"], 90)
        # Crossed long before the damage tick: not the same event.
        self.assertEqual(run(3000.0, 0.0)["est_hits"], 0)

    def test_terrapin_shell_duration_and_early_break(self):
        match = {
            "duration_s": 200,
            "players": [
                {
                    "name": "Shell", "me": False, "team": 0, "tank": "Terrapin",
                    "health": [[0, 2000], [12.0, 1750], [15.0, 1600], [55.0, 1500]],
                },
            ],
            "deaths": [],
            "review": {},
            "telemetry": {
                "cue_log": _cue_log([
                    (10.0, "Shell", "CommanderAbilities.TurtleShell.Active"),
                    (50.0, "Shell", "CommanderAbilities.TurtleShell.Active"),
                ]),
                "timelines": {
                    "Shell": {"abilities": [18.5, 67.0]},
                },
            },
        }
        res = abilities.summarize_match(match, classified=[])
        self.assertEqual(len(res["terrapin"]), 1)
        row = res["terrapin"][0]
        self.assertEqual(row["casts"], 2)
        self.assertEqual(row["broken_early"], 1)
        self.assertEqual(row["full_timer"], 1)
        self.assertAlmostEqual(row["total_active_s"], 25.5, places=1)
        self.assertAlmostEqual(row["avg_duration_s"], 12.8, places=1)
        self.assertEqual(row["damage_taken_active"], 500)
        self.assertEqual(row["hits_taken_active"], 3)
        self.assertTrue(row["casts_detail"][0]["broken_early"])
        self.assertFalse(row["casts_detail"][1]["broken_early"])

    def test_the_shell_ends_when_its_last_block_is_gone(self):
        """The replay counts the blocks left, so its end is not the next cooldown but the moment the count reaches none."""
        match = {
            "duration_s": 200, "deaths": [], "review": {},
            "players": [{"name": "Shell", "me": False, "team": 0, "tank": "Terrapin", "health": [[0, 2000]]}],
            "telemetry": {
                "cue_log": _cue_log([(10.0, "Shell", "CommanderAbilities.TurtleShell.Active")]),
                "timelines": {"Shell": {"abilities": [30.0]}},
                "shell_blocks": {"Shell": [[10.0, 3], [14.0, 1], [16.5, 0], [60.0, 3]]},
            },
        }
        cast = abilities.summarize_match(match, classified=[])["terrapin"][0]["casts_detail"][0]
        self.assertEqual((cast["end"], cast["broken_early"]), (16.5, True))
        self.assertEqual(cast["blocks"], [[10.0, 3], [14.0, 1], [16.5, 0]])

    def test_cross_summary_and_server_route(self):
        store = Store(":memory:")
        try:
            store.db.execute(
                "INSERT INTO replays (sha256, archive_path, match_id, extractor_version)"
                " VALUES ('sha-test-m1', 'm1.replay', 'm1', 13)"
            )
            store.db.execute(
                "INSERT INTO matches (match_id, replay_sha256, started_at, map, mode, duration_s, status, winning_team, warnings)"
                " VALUES ('m1', 'sha-test-m1', '2026-12-19T12:00:00Z', 'Core', 'Standard', 200, 'complete', 0, '[]')"
            )
            store.db.execute(
                "INSERT INTO match_players (match_id, name, steam_id, team, tank, damage, blocked, assist, kills)"
                " VALUES ('m1', 'Me', '76561198000000001', 0, 'Terrapin', 1200, 800, 100, 1)"
            )
            store.db.execute(
                "INSERT INTO timelines (match_id, name, health, track) VALUES ('m1', 'Me', ?, ?)",
                (json.dumps([[0, 2000], [15.0, 1700]]), json.dumps([[0, 0, 0], [30, 0, 0]])),
            )
            extra = {
                "telemetry": {
                    "cue_log": _cue_log([(10.0, "Me", "CommanderAbilities.TurtleShell.Active")]),
                    "timelines": {"Me": {"abilities": [26.8]}},
                }
            }
            store.db.execute("INSERT INTO match_extra (match_id, data) VALUES ('m1', ?)", (json.dumps(extra),))
            store.set_setting("me", "76561198000000001")
            store.db.commit()

            agg = server.answer(store, "/api/ability-impact", {})
            self.assertIsNotNone(agg)
            self.assertEqual(agg["terrapin"]["matches"], 1)
            self.assertEqual(agg["terrapin"]["casts"], 1)
            self.assertEqual(agg["terrapin"]["full_timer"], 1)
            self.assertAlmostEqual(agg["terrapin"]["median_duration_s"], 16.8, places=1)
            self.assertEqual(agg["terrapin"]["damage_taken_active"], 300)

            detail = server.answer(store, "/api/match", {"id": ["m1"]})
            self.assertIsNotNone(detail)
            self.assertIsNotNone(detail["ability_impact"])
            self.assertEqual(detail["ability_impact"]["terrapin"][0]["full_timer"], 1)
            self.assertIn("Terrapin Armored Shell ran 1 time for 16.8 s total", json.dumps(detail["narrative"]))
        finally:
            store.close()


if __name__ == "__main__":
    unittest.main()
