import unittest

from tyr_tracker import gamedata, points


def talent(tank, name):
    c = gamedata.catalog()
    return next((k, v["point_values"]) for k, v in c["talents"].items() if k.startswith(tank + ".") and v["name"] == name)


class Points(unittest.TestCase):
    def solve(self, build, components=()):
        return {x["name"]: x["points"] for x in points.solve("Slow", build, components)}

    def test_points_are_read_from_the_difference(self):
        _, health = talent("Slow", "Max Health")
        self.assertEqual(self.solve({"MaxHealth": [2000 + health[2], 2000]}), {"Max Health": 3})
        self.assertEqual(self.solve({"MaxHealth": [2000, 2000]}), {"Max Health": 0})

    def test_components_are_taken_out_first_and_percentages_add_up(self):
        _, hull = talent("Slow", "Hull Rotation Speed")
        self.assertEqual(self.solve({"HullTraverseSpeed": [25 * (1.12 + hull[4] - 1), 25]}, ["RedirectorGear"]), {"Hull Rotation Speed": 5})
        _, health = talent("Slow", "Max Health")
        self.assertEqual(self.solve({"MaxHealth": [round((2000 + health[0]) * 1.085), 2000]}, ["Bulkheads"]), {"Max Health": 1})

    def test_energy_aim_and_shell_talents(self):
        _, start = talent("Healer", "Starting Energy")
        solve = lambda tank, build, comps=(): {x["name"]: x["points"] for x in points.solve(tank, build, comps)}
        self.assertEqual(solve("Healer", {"InitialAbilityResource": [(33 + start[1] + 7.5) * 1.3, 33]}, ["EnergyExpander", "Synchronizer"]), {"Starting Energy": 2})
        _, taken = talent("Slow", "Damage Taken Energy")
        self.assertEqual(solve("Slow", {"DamageTakenEnergy": [0.005 * taken[0], 0.005]}), {"Damage Taken Energy": 1})   # small numbers are not lost in rounding
        _, more = talent("Blink", "Secondary Shells")
        self.assertEqual(solve("Blink", {"SecondaryShells": [2 * (2 + more[2]), 2]}, ["Duplicator"])["Secondary Shells"], 3)

    def test_max_energy_and_bubble_duration(self):
        _, more = talent("Slow", "Max Energy")
        self.assertEqual(self.solve({"MaxAbilityResource": [(100 + more[1]) * 1.3, 100]}, ["EnergyExpander"]), {"Max Energy": 2})
        self.assertEqual(self.solve({"MaxAbilityResource": [146.2, 100]}, ["EnergyExpander"]), {"Max Energy": 1})   # 146.25, kept to a tenth
        self.assertEqual(self.solve({"AbilityDuration": [17.4, 15]}), {"Repulsor Duration": 2})

    def test_what_a_match_shows_of_them(self):
        bubble = lambda t, end: {"kind": "bubble", "player": "Me", "t": t, "end": end}
        seen = lambda *bubbles: points.seen("Slow", "Me", {"energy": {"Me": {"max": 112.5}}, "abilities": list(bubbles)}, 300)
        self.assertEqual(seen(bubble(50, 69.8), bubble(290, 300)), {"MaxAbilityResource": [112.5, 100], "AbilityDuration": [19.8, 15]})
        self.assertNotIn("AbilityDuration", seen(bubble(290, 300)))   # cut short by the end of the match
        self.assertEqual(points.seen("Slow", "Me", None, 300), {})

    def test_the_talents_the_replay_names_settle_a_tie_and_veto_a_contradiction(self):
        both = [k for k, t in gamedata.catalog()["talents"].items() if k.startswith("Sonar.") and t["name"] == "Max Health"]
        small, large = sorted(both, key=lambda k: gamedata.catalog()["talents"][k]["point_values"][0])
        build = {"MaxHealth": [2170, 2050]}   # 120: four small points, or three large ones
        found = lambda named: {x["key"]: x["points"] for x in points.solve("Sonar", build, [], named=named)}
        self.assertEqual(found(None), {})
        self.assertEqual(found({large.split(".")[1]}), {small.split(".")[1]: 0, large.split(".")[1]: 3})
        self.assertEqual({x["name"] for x in points.solve("Slow", {"MaxHealth": [2000, 2000]}, [], named={"Talent999"})}, {"Max Health"})
        key = next(k for k, t in gamedata.catalog()["talents"].items() if k.startswith("Slow.") and t["name"] == "Max Health").split(".")[1]
        self.assertEqual(points.solve("Slow", {"MaxHealth": [2000, 2000]}, [], named={key}), [])   # named, yet no change: read too early

    def test_a_number_nothing_explains_is_left_out(self):
        self.assertEqual(self.solve({"MaxHealth": [2007, 2000]}), {})
        self.assertEqual(points.solve("Slow", None, []), [])
        self.assertEqual(points.solve(None, {"MaxHealth": [1, 1]}, []), [])

    def test_the_hidden_components_exist_and_change_no_stat(self):
        for name in points.HIDDEN:
            self.assertIn(name, gamedata.catalog()["components"])
            self.assertNotIn(name, {**points.COMPONENTS, **points.MAYBE})


if __name__ == "__main__":
    unittest.main()
