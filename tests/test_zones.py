"""Supply zones: taking one, leaving early, and when it is back."""
import struct
import unittest
from types import SimpleNamespace

from tyr_tracker import detail

CLS = "BP_AmmunitionZone_C"
SITES = {7: ("ammo", 100, 200)}


def state(timer=(), cooldown=()):
    left = [(t, 0, 7, 64, struct.pack("<d", v)) for t, v in timer]
    return SimpleNamespace(raw_prop_samples={(CLS, "CurrentCaptureTimer"): left,
                                             (CLS, "bIsOnCooldown"): [(t, 0, 7, 1, bytes([v])) for t, v in cooldown]})


class Zones(unittest.TestCase):
    def test_a_stay_that_ends_early_and_one_that_takes_it(self):
        early = [(5 + k / 4, 10 - k / 4) for k in range(9)] + [(7.1, 0.0)]
        taken = [(20 + k / 4, 10 - k / 4) for k in range(40)] + [(30.0, -0.01)]
        one, two = detail.collect_zone_captures(state(early + taken), SITES)
        self.assertEqual((one["done"], one["points"][0], one["points"][-1]), (False, [5, 10], [7.1, 8]))
        self.assertEqual((two["done"], two["points"], two["x"], two["kind"]), (True, [[20, 10], [30, 0]], 100, "ammo"))

    def test_a_pause_is_kept(self):
        rows = [(0, 10), (2, 8), (6, 8), (7, 7)]
        self.assertEqual(detail.collect_zone_captures(state(rows), SITES)[0]["points"], [[0, 10], [2, 8], [6, 8], [7, 7]])

    def test_when_a_zone_is_back(self):
        found = detail.collect_zone_events(None, state(cooldown=[(30, 1), (210, 0), (300, 1)]), SITES)
        self.assertEqual([(z["t"], z["ready"]) for z in found], [(30, 210), (300, None)])

    def test_unreadable_rows_are_left_out(self):
        self.assertEqual(detail.collect_zone_captures(state([(1, float("nan")), (2, 5e9)]), SITES), [])
        self.assertEqual(detail.collect_zone_captures(state([(1, 10), (2, 9)]), {}), [])


if __name__ == "__main__":
    unittest.main()
