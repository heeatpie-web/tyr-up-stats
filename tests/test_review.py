import unittest

from tyr_tracker import review


def tank(name, team, track, health):
    return {"name": name, "team": team, "tank": name.title(), "track": track, "health": health}


class Review(unittest.TestCase):
    def setUp(self):
        still = lambda x, y: [[t, x, y] for t in range(0, 61)]
        self.players = [
            tank("me", 0, still(0, 0), [[0, 1000], [20, 800], [40, 0]]),
            tank("friend", 0, still(30_000, 0), [[0, 1000]]),
            tank("near", 1, still(8_000, 0), [[0, 1000], [30, 700]]),
            tank("far", 1, still(90_000, 0), [[0, 1000]]),
        ]
        self.deaths = [{"victim": "me", "killer": "far", "t": 40, "x": 0, "y": 0}]
        self.match = {"players": self.players, "deaths": self.deaths, "duration_s": 60}

    def test_hits_name_the_nearest_enemy_in_range_and_kills_exactly(self):
        hits = review.review(self.match, "me")["hits"]
        first, kill, other = (next(h for h in hits if h["victim"] == v and h["t"] == t) for v, t in (("me", 20), ("me", 40), ("near", 30)))
        self.assertEqual((first["source"], first["amount"], first["range"]), ("near", 200, 8000))
        self.assertTrue(kill["exact"])
        self.assertEqual(kill["source"], "far")  # the replay says so, even though "near" was closer
        self.assertEqual(other["source"], "me")

    def test_contact_fights_and_your_summary(self):
        r = review.review(self.match, "me")
        self.assertTrue(r["contacts"])
        self.assertTrue(all(abs(c[1] - 4000) < 1 for c in r["contacts"]))  # only "me" and "near" were close
        fight = r["fights"][0]
        self.assertEqual((fight["lost"], fight["killed"], fight["taken"], fight["dealt"]), (1, 0, 1000, 300))
        me = r["me"]
        self.assertEqual((me["taken"], me["alive"], me["killer"], me["ally_gap_m"]), (1000, 40, "far", 300))
        self.assertEqual(me["taken_by"], [("Far", 800), ("Near", 200)])
        self.assertTrue(any("300 m from the nearest teammate" in text for text in r["lessons"]))

    def test_no_position_means_no_source(self):
        self.players[2]["track"] = []
        hits = review.review(self.match, "me")["hits"]
        self.assertIsNone(next(h for h in hits if h["t"] == 20)["source"])


if __name__ == "__main__":
    unittest.main()
