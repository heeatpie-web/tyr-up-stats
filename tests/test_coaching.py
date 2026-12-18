import unittest

from tyr_tracker import coaching


class Thirds(unittest.TestCase):
    def test_exact_thirds_from_running_totals(self):
        series = [{"t": 10, "damage": 0, "damage_taken": 0}, {"t": 50, "damage": 300, "damage_taken": 100},
                  {"t": 150, "damage": 900, "damage_taken": 400}, {"t": 280, "damage": 1000, "damage_taken": 1400}]
        found = {"duration_s": 300, "review": {"my_stats_over_time": series}}
        self.assertEqual(coaching.thirds(found), [{"dealt": 300, "taken": 100}, {"dealt": 600, "taken": 300}, {"dealt": 100, "taken": 1000}])

    def test_no_series_means_no_exact_thirds(self):
        self.assertIsNone(coaching.thirds({"duration_s": 300, "review": {"my_stats_over_time": []}}))

    def test_neighbours_stay_on_the_map(self):
        self.assertEqual(sorted(coaching._neighbours("A1")), ["A2", "B1", "B2"])


if __name__ == "__main__":
    unittest.main()
