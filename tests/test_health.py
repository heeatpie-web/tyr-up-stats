"""Health comes from the current-health attribute only, never the maximum."""
import struct
import types
import unittest

from tyr_tracker import detail


def _row(t, actor, value):
    return (t, 0, actor, 32, struct.pack("<f", value))


class HealthTests(unittest.TestCase):
    def test_rising_maximum_is_not_a_hit(self):
        maximum = [_row(0.1, 7, 2060), _row(60.0, 7, 2100), _row(90.0, 7, 2140)]
        now = [_row(0.1, 7, 2060), _row(60.0, 7, 1900), _row(90.0, 7, 1700)]
        state = types.SimpleNamespace(
            handle_rows={("TyrAttributeSetHealth", 1): maximum, ("TyrAttributeSetHealth", detail.HEALTH_NOW): now},
            raw_prop_samples={("TyrAttributeSetHealth", "CurrentValue"): sorted(maximum + now)})
        self.assertEqual(detail.collect_health(state), {7: [(0.1, 2060), (60.0, 1900), (90.0, 1700)]})

    def test_without_handles_falls_back_to_every_current_value(self):
        state = types.SimpleNamespace(raw_prop_samples={("TyrAttributeSetHealth", "CurrentValue"): [_row(1.0, 3, 500)]})
        self.assertEqual(detail.collect_health(state), {3: [(1.0, 500)]})


if __name__ == "__main__":
    unittest.main()
