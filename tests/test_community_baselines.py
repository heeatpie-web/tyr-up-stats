"""TyrStats community baselines: the newest-update tank page, the refresh limits, and
your numbers next to the community's. Never touches the network."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tyr_tracker import community

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "community" / "baselines.json").read_text(encoding="utf-8"))
NEWEST = "https://tyrstats.com/vehicles?versions=%2B%2BTyr%2Brelease-CL-43444"


def page(*parts):
    """A tiny Next.js page whose flight text is `parts`, split over two chunks."""
    text = "".join(parts)
    half = len(text) // 2
    return "".join(f"<script>self.__next_f.push([1,{json.dumps(piece)}])</script>"
                   for piece in (text[:half], text[half:])).encode()


def vehicles(rows, versions=True):
    parts = [json.dumps({"data": {"rows": rows, "totalCount": len(rows)}}),
             '"maps":' + json.dumps(FIXTURE["calibrations"])]
    if versions:
        parts.append('"versionOptions":' + json.dumps(FIXTURE["versionOptions"]))
    return page(*parts)


class Fetcher:
    """Serves the fixture pages; anything else is 'offline'. Records each URL asked."""

    def __init__(self):
        self.asked = []
        self.pages = {community.VEHICLES: vehicles(FIXTURE["overall"]), NEWEST: vehicles(FIXTURE["newest"], versions=False),
                      community.VEHICLES_ON[1]: vehicles(FIXTURE["overall"], versions=False)}

    def __call__(self, url):
        self.asked.append(url)
        if url in self.pages:
            return self.pages[url]
        raise OSError("offline")

    def tyrstats(self):
        return [u for u in self.asked if u.startswith(community.TYRSTATS)]


class NoNetwork(unittest.TestCase):
    def setUp(self):
        def refuse(*args, **kwargs):
            raise AssertionError("a test tried to use the network")
        for target in ("tyr_tracker.community._OPENER.open", "urllib.request.urlopen"):
            patcher = mock.patch(target, refuse)
            patcher.start()
            self.addCleanup(patcher.stop)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)


class Versions(NoNetwork):
    def test_newest_update_is_by_number_not_order(self):
        tags = community.parse_versions(vehicles(FIXTURE["overall"]).decode())
        self.assertEqual(tags, ["++Tyr+release-CL-41548", "++Tyr+release-CL-43444", "++Tyr+release-CL-40016"])
        self.assertEqual(community.newest_version(tags), ("++Tyr+release-CL-43444", 43444))
        self.assertIsNone(community.newest_version([]))
        self.assertEqual(community.parse_versions(vehicles(FIXTURE["overall"], versions=False).decode()), [])

    def test_version_url_is_exact(self):
        self.assertEqual(community.version_url("++Tyr+release-CL-43444"), NEWEST)
        self.assertTrue(community.allowed(NEWEST))
        for bad in ("CL-43444", "++Tyr+release-CL-43444&maps=1", "++Tyr+release-CL-", None, "../admin"):
            with self.assertRaises(community.BadData):
                community.version_url(bad)

    def test_other_addresses_are_refused_before_any_request(self):
        opened = []
        for url in (NEWEST + "&page=2", "https://tyrstats.com/vehicles?versions=foo", "https://tyrstats.com/match-performances",
                    "https://tyrstats.com/match-performances?page=2", "https://tyrstats.com/players", "https://tyrstats.com/player/1",
                    "https://tyrstats.com/timeline", "http://tyrstats.com/vehicles?versions=%2B%2BTyr%2Brelease-CL-43444"):
            self.assertFalse(community.allowed(url) and url.startswith("https://"), url)
            with self.assertRaises(community.BadData):
                community.get(url, open_url=lambda request, timeout: opened.append(request))
        self.assertEqual(opened, [])

    def test_no_address_is_disallowed_by_robots(self):
        for url in [*community.URLS, NEWEST]:
            if url.startswith(community.TYRSTATS):
                path = url[len(community.TYRSTATS):]
                self.assertFalse(any(path.startswith(p) for p in community.ROBOTS_DISALLOW), url)

    def test_user_agent_names_only_the_app(self):
        self.assertRegex(community.USER_AGENT, r"^TyrUpStats/[\w.]+ \(personal stats app\)$")


class Refresh(NoNetwork):
    def test_first_refresh_is_a_handful_and_keeps_the_newest_update(self):
        fetch = Fetcher()
        summary = community.refresh(self.dir, now=1000, fetch=fetch)
        self.assertEqual(summary["tyrstats"], "partial")  # builds and sides are 'offline' here
        self.assertLessEqual(len(fetch.tyrstats()), 6)
        self.assertEqual(fetch.tyrstats()[:2], [community.VEHICLES, NEWEST])
        self.assertTrue(all(community.allowed(u) for u in fetch.asked))
        cache = community.load(self.dir)
        update = cache["current_update"]
        self.assertEqual((update["version"], update["label"]), (43444, "CL-43444"))
        self.assertEqual([r["tank"] for r in update["tanks"]], ["Slow"])
        self.assertEqual(update["tanks"][0]["games"], 40)
        shares = [r["pick_share"] for r in cache["tanks"]["overall"]]
        self.assertAlmostEqual(sum(shares), 1.0)
        self.assertAlmostEqual(dict(zip([r["tank"] for r in cache["tanks"]["overall"]], shares))["Slow"], 0.75)
        self.assertIn("Ranked", cache["modes"])

    def test_cache_holds_totals_only(self):
        community.refresh(self.dir, now=1000, fetch=Fetcher())
        text = (self.dir / "community" / "tyrstats.json").read_text(encoding="utf-8")
        for field in ("playerName", "steamId", "steam_id", "matchGuid", "matchPerformanceId"):
            self.assertNotIn(field, text)

    def test_force_is_limited_to_once_per_five_minutes(self):
        community.refresh(self.dir, now=1000, fetch=Fetcher())
        fetch = Fetcher()
        summary = community.refresh(self.dir, now=1000 + community.MIN_GAP - 1, fetch=fetch, force=True)
        self.assertEqual(fetch.asked, [])
        self.assertTrue(summary["limited"])
        self.assertEqual(summary["retry_in"], 1)
        self.assertEqual(summary["tyrstats"], "skipped")
        summary = community.refresh(self.dir, now=1000 + community.MIN_GAP, fetch=fetch, force=True)
        self.assertNotIn("limited", summary)
        self.assertEqual(fetch.tyrstats(), [])   # TyrStats is left alone for longer
        community.refresh(self.dir, now=1000 + community.TYRSTATS_GAP, fetch=fetch, force=True)
        self.assertEqual(fetch.tyrstats()[:2], [community.VEHICLES, NEWEST])
        self.assertLessEqual(len(fetch.tyrstats()), 6)

    def test_offline_switch_fetches_nothing(self):
        fetch = Fetcher()
        with mock.patch.dict("os.environ", {community.OFFLINE: "1"}):
            self.assertEqual(community.refresh(self.dir, now=1000, fetch=fetch, force=True), {"offline": True, "errors": []})
            with self.assertRaises(community.BadData):
                community.get(community.VEHICLES, open_url=lambda request, timeout: fetch(request.full_url))
        self.assertEqual(fetch.asked, [])

    def test_map_pages_rotate_two_at_a_time(self):
        fetch = Fetcher()
        community.refresh(self.dir, now=1000, fetch=fetch)
        self.assertEqual([u for u in fetch.tyrstats() if "maps=" in u], [community.VEHICLES_ON[1], community.VEHICLES_ON[2]])
        fetch.asked.clear()
        self.assertEqual(community.refresh(self.dir, now=1000 + community.MAP_GAP - 1, fetch=fetch)["tyrstats"], "skipped")
        community.refresh(self.dir, now=1000 + community.MAP_GAP, fetch=fetch)
        self.assertEqual(fetch.tyrstats(), [community.VEHICLES_ON[3], community.VEHICLES_ON[4]])

    def test_a_missing_update_list_keeps_the_old_update(self):
        community.refresh(self.dir, now=1000, fetch=Fetcher())
        fetch = Fetcher()
        fetch.pages[community.VEHICLES] = vehicles(FIXTURE["overall"], versions=False)
        community.refresh(self.dir, now=1000 + 25 * 3600, fetch=fetch)
        self.assertNotIn(NEWEST, fetch.asked)
        cache = community.load(self.dir)
        self.assertEqual(cache["current_update"]["version"], 43444)
        self.assertTrue(any("listed no game updates" in e for e in cache["errors"]))


def game(tank, damage, won=True, left=False, version=41548, **extra):
    return {"tank": tank, "damage": damage, "blocked": extra.get("blocked", 500), "assist": extra.get("assist", 600),
            "kills": extra.get("kills", 1), "won": won, "left": left, "game_version": version}


class Baselines(NoNetwork):
    def cache(self):
        community.refresh(self.dir, now=1000, fetch=Fetcher())
        return community.load(self.dir)

    def test_your_tanks_against_the_community(self):
        mine = [game("Slow", 1500), game("Slow", 1700, won=None, version=43444), game("Slow", 300, won=False, left=True),
                game("Ram", 1200, kills=2), game("Wall", 900)]
        found = community.baselines(self.cache(), mine)
        rows = {r["tank"]: r for r in found["tanks"]}
        self.assertEqual([r["tank"] for r in found["tanks"]][0], "Slow")  # most played first
        helio = rows["Slow"]
        # The game you left counts for games and the win range, not for the averages.
        self.assertEqual((helio["you"]["games"], helio["you"]["n"], helio["you"]["damage"]), (3, 2, 1600))
        self.assertEqual(helio["you"]["median_damage"], 1600)
        self.assertIsNone(helio["you"]["rate"])  # one result unknown: a range, never a rate
        self.assertEqual((helio["you"]["low"], helio["you"]["high"]), (1 / 3, 2 / 3))
        self.assertEqual(helio["community"]["avg_damage"], 1400)
        self.assertEqual(helio["delta"]["damage"]["diff"], 200)
        self.assertAlmostEqual(helio["delta"]["damage"]["share"], 200 / 1400)
        # On the newest update: only your game from that update, against TyrStats on it.
        self.assertEqual((helio["you_update"]["n"], helio["you_update"]["damage"]), (1, 1700))
        self.assertEqual(helio["community_update"]["games"], 40)
        self.assertAlmostEqual(helio["delta_update"]["damage"]["share"], 100 / 1600)
        self.assertEqual(found["update"]["label"], "CL-43444")
        self.assertEqual(rows["Ram"]["delta"]["kills"]["diff"], 0.5)
        self.assertIsNone(rows["Ram"]["you_update"])
        self.assertIsNone(rows["Ram"]["community_update"])
        self.assertIsNone(rows["Wall"]["community"])  # TyrStats has no row for it here
        self.assertEqual(rows["Wall"]["delta"], {})
        self.assertNotIn("dpm", helio["delta"])  # TyrStats has no match length

    def test_partial_games_are_left_out_of_averages(self):
        mine = [game("Slow", 1500), {**game("Slow", 200), "partial": True}]
        helio = community.baselines(self.cache(), mine)["tanks"][0]
        self.assertEqual((helio["you"]["games"], helio["you"]["n"], helio["you"]["damage"]), (2, 1, 1500))

    def test_nothing_cached_or_no_games(self):
        empty = community.load(self.dir)
        found = community.baselines(empty, [game("Slow", 1500)])
        self.assertIsNone(found["update"])
        self.assertIsNone(found["fetched_at"])
        self.assertIsNone(found["tanks"][0]["community"])
        self.assertEqual(community.baselines(self.cache(), [])["tanks"], [])
        self.assertEqual(community.baselines(empty, None)["tanks"], [])


if __name__ == "__main__":
    unittest.main()
