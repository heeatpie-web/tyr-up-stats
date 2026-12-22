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
