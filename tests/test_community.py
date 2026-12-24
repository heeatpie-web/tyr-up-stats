import json
import tempfile
import unittest
import urllib.error
from pathlib import Path

from tyr_tracker import buildcode, community, gamedata

FIXTURES = Path(__file__).parent / "fixtures" / "community"
PAGES = {community.VEHICLES: "vehicles.html", community.VEHICLES_ON[1]: "vehicles_map1.html",
         community.BUILDS: "builds.html", community.MAPS: "maps.html",
         community.NEWS: "news.json", community.PLAYERS: "players.json"}


def fixture(name):
    return (FIXTURES / name).read_bytes()


def page(*lines):
    """A tiny Next.js page with these flight lines, split over two chunks."""
    text = "".join(lines)
    half = len(text) // 2
    return "".join(f"<script>self.__next_f.push([1,{json.dumps(part)}])</script>"
                   for part in (text[:half], text[half:])).encode()


class Fetcher:
    """Serves fixtures; other map pages are 'offline'. Records every URL asked for."""

    def __init__(self, overrides=None):
        self.asked, self.overrides = [], overrides or {}

    def __call__(self, url):
        self.asked.append(url)
        if url in self.overrides:
            value = self.overrides[url]
            if isinstance(value, Exception):
                raise value
            return value
        if url in PAGES:
            return fixture(PAGES[url])
        raise OSError("offline")


class Parsing(unittest.TestCase):
    def test_flight_joins_chunks_split_mid_string(self):
        rows = community.parse_vehicles(fixture("vehicles.html").decode())
        self.assertEqual({r["vehicleName"] for r in rows}, {"Fortis", "Deadeye", "Helio", "Alecto", "Mysterytank"})
        self.assertTrue(all(0 <= r["winrate"] <= 1 for r in rows))

    def test_calibrations_come_from_the_map_list(self):
        maps = community.parse_calibrations(fixture("vehicles.html").decode())
        fields = next(m for m in maps if m["mapId"] == 1)
        self.assertEqual(fields["name"], "Fields")
        self.assertIn("worldSize", fields["calibration"])

    def test_never_evaluated(self):
        evil = page('11:{"data":{"rows":__import__("os").system("echo hi")}}\n')
        with self.assertRaises(community.BadData):
            community.parse_vehicles(evil.decode())
        self.assertNotIn("eval(", Path(community.__file__).read_text(encoding="utf-8"))

    def test_bad_rows_are_refused(self):
        bad = page('11:{"data":{"rows":[{"vehicleName":"Fortis","games":10,"winrate":7}]}}\n')
        with self.assertRaises(community.BadData):
            community.parse_vehicles(bad.decode())

    def test_maps_timeout_is_an_error(self):
        with self.assertRaisesRegex(community.BadData, "timed out"):
            community.parse_sides(fixture("maps_timeout.html").decode())

    def test_sides(self):
        sides = community.tidy_sides(community.parse_sides(fixture("maps.html").decode()), community.map_names(None))
        by = {s["map"]: s for s in sides}
        self.assertNotIn(None, by)  # map 8 (Sandbox) is left out
        self.assertEqual(set(by), {"Fields", "Wind Valley", "Dunes"})
        self.assertAlmostEqual(by["Fields"]["upper_rate"] + by["Fields"]["lower_rate"], 1)
        self.assertEqual(by["Dunes"]["upper_known"], 1)  # small samples keep their counts

    def test_no_known_results_means_no_rate(self):
        sides = community.tidy_sides([{"mapId": 9, "rows": []}], community.map_names(None))
        self.assertEqual((sides[0]["map"], sides[0]["upper_rate"], sides[0]["lower_rate"]), ("Ruins", None, None))

    def test_news_is_plain_text(self):
        news = community.parse_news(fixture("news.json"))
        self.assertEqual(len(news), 2)
        text = "\n".join(p for item in news for p in item["paragraphs"])
        self.assertNotRegex(text, r"[\[\]<>]")
        self.assertIn("• Fuse has graduated to the main tank lineup.", news[1]["paragraphs"])
        self.assertIn("See the forum & more.", news[1]["paragraphs"])
        self.assertNotIn("example.com", text)
        self.assertTrue(all(i["url"].startswith("https://store.steampowered.com/news/app/2445260/view/") for i in news))
        self.assertNotIn("author", news[0])

    def test_bbcode(self):
        self.assertEqual(community.bbcode_text('[h2][b]New[/b][/h2][p]A <i>b</i>[/p][list][*]one[/*][*][p]two[/p][/*][/list]'
                                               '[previewyoutube="x;full"][/previewyoutube][img src="y"][/img]'),
                         ["New", "A b", "• one", "• two"])

    def test_players(self):
        self.assertEqual(community.parse_players(fixture("players.json")), 853)
        with self.assertRaises(community.BadData):
            community.parse_players(b'{"response":{"result":42}}')


class Names(unittest.TestCase):
    def test_tank_names(self):
        lookup = community.tank_lookup()
        for name, code in (("Fortis", "Brawler"), ("Deadeye", "Deadeye"), ("helio", "Slow"), ("Slow", "Slow")):
            self.assertEqual(community.tank_codename({"vehicleName": name}, lookup), code)
        self.assertIsNone(community.tank_codename({"vehicleName": "Mysterytank"}, lookup))
        # A renamed tank still matches by its picture, which is named after the codename.
        self.assertEqual(community.tank_codename({"vehicleName": "Newname", "vehicleImageUrl": "/imgs/vehicles/brawler.png"},
                                                 lookup), "Brawler")

    @unittest.skipUnless(gamedata.catalog()["tanks"], "game data submodule is missing")
    def test_current_official_names_match_too(self):
        self.assertEqual(community.tank_codename({"vehicleName": "Parallax"}, community.tank_lookup()), "Deadeye")

    def test_map_names(self):
        self.assertEqual(community.our_map("WindValley"), "Wind Valley")
        names = community.map_names(None)
        self.assertEqual((names[3], names[10]), ("Wind Valley", "Core"))
        self.assertNotIn(8, names)
        self.assertNotIn(12, names)


class Builds(unittest.TestCase):
    def setUp(self):
        self.warnings = []
        self.found = community.tidy_builds(community.parse_builds(fixture("builds.html").decode()), self.warnings)

    def test_top_builds(self):
        listed = self.found["tanks"]
        self.assertEqual({b["tank"] for b in listed}, {"Blink", "Burn", "Brawler"})
        self.assertTrue(all(b["rank"] <= community.TOP_BUILDS and b["players"] > 0 for b in listed))
        first = next(b for b in listed if b["tank"] == "Blink" and b["rank"] == 1)
        self.assertIn("VulnBreaker", first["components"])
        self.assertTrue(all("." not in part for b in listed for part in b["components"] + b["ammo"]))

    @unittest.skipUnless(gamedata.catalog()["tanks"], "game data submodule is missing")
    def test_codes_round_trip_or_are_none(self):
        coded = [b for b in self.found["tanks"] if b["code"]]
        self.assertTrue(coded)
        for b in coded:
            build = buildcode.decode(b["code"])
            self.assertEqual(build["tank"], f"Gameplay.Vehicle.{b['tank']}")
            self.assertEqual(sorted(c.rsplit(".", 1)[-1] for c in build["components"] if c), sorted(b["components"]))
        # One fixture build has a single extra shell, which the build editor can't encode.
        self.assertTrue(any(b["code"] is None and len(b["ammo"]) == 1 for b in self.found["tanks"]))


class Refresh(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)

    def test_first_refresh_then_load(self):
        fetch = Fetcher()
        summary = community.refresh(self.dir, now=1000, fetch=fetch)
        self.assertEqual((summary["players"], summary["news"], summary["tyrstats"]), ("fetched", "fetched", "partial"))
        self.assertTrue(all(community.allowed(u) for u in fetch.asked))
        self.assertLessEqual(len([u for u in fetch.asked if "tyrstats.com" in u]), 6)
        self.assertTrue(all(u.startswith("https://") for u in fetch.asked))
        self.assertFalse(any(part in u for u in fetch.asked for part in ("/player", "/matches", "/ranked")))
        cache = community.load(self.dir)
        self.assertEqual(cache["source"], "TyrStats (community uploads)")
        self.assertEqual(cache["players"], 853)
        self.assertEqual(len(cache["news"]), 2)
        self.assertEqual(len(cache["maps"]), 10)
        self.assertEqual(cache["fetched_at"]["players"], "1970-01-01T00:16:40+00:00")
        self.assertIn("Mysterytank", " ".join(cache["warnings"]))
        overall = community.tank_rates(cache)
        self.assertEqual([r["tank"] for r in overall][:1], ["Brawler"])
        self.assertEqual(overall, sorted(overall, key=lambda r: -r["win_rate"]))
        self.assertEqual({r["map"] for r in community.tank_rates(cache, "Fields")}, {"Fields"})
        self.assertEqual(community.tank_rates(cache, "Nowhere"), [])
        self.assertTrue((self.dir / "community" / "tyrstats.json").exists())

    def test_intervals(self):
        community.refresh(self.dir, now=1000, fetch=Fetcher())
        fetch = Fetcher()
        self.assertEqual(community.refresh(self.dir, now=1000 + 59 * 60, fetch=fetch)["players"], "skipped")
        self.assertEqual(fetch.asked, [])
        summary = community.refresh(self.dir, now=1000 + 61 * 60, fetch=fetch)
        self.assertEqual((summary["players"], summary["news"], summary["tyrstats"]), ("fetched", "skipped", "skipped"))
        # Six hours on, only the next two per-map pages are due.
        fetch.asked.clear()
        summary = community.refresh(self.dir, now=1000 + 6 * 3600, fetch=fetch)
        self.assertEqual((summary["news"], summary["tyrstats"]), ("fetched", "partial"))
        self.assertEqual([u for u in fetch.asked if "tyrstats" in u], [community.VEHICLES_ON[3], community.VEHICLES_ON[4]])
        self.assertEqual(community.refresh(self.dir, now=1000 + 24 * 3600, fetch=fetch)["tyrstats"], "partial")
        # A forced refresh a second later asks nothing again: the 5 minute floor.
        fetch.asked.clear()
        summary = community.refresh(self.dir, now=1001 + 24 * 3600, fetch=fetch, force=True)
        self.assertEqual((summary["tyrstats"], summary["news"], summary["players"]), ("skipped",) * 3)
        self.assertEqual(fetch.asked, [])
        self.assertTrue(summary["limited"])
        self.assertEqual(community.refresh(self.dir, now=1000 + 24 * 3600 + community.TYRSTATS_GAP, fetch=fetch, force=True)["tyrstats"], "partial")

    def test_failure_keeps_old_cache_and_waits(self):
        community.refresh(self.dir, now=1000, fetch=Fetcher())
        before = community.load(self.dir)
        broken = Fetcher({url: OSError("no network") for url in community.URLS})
        summary = community.refresh(self.dir, now=1000 + 25 * 3600, fetch=broken)
        self.assertEqual((summary["players"], summary["news"], summary["tyrstats"]), ("failed", "failed", "failed"))
        self.assertEqual(broken.asked.count(community.BUILDS), 0)  # stops after the first TyrStats page fails
        after = community.load(self.dir)
        for key in ("tanks", "builds", "sides", "maps", "news", "players", "fetched_at"):
            self.assertEqual(after[key], before[key], key)
        self.assertTrue(any("no network" in e for e in after["errors"]))
        self.assertFalse(any("Traceback" in e for e in after["errors"]))
        # A failed attempt still counts, so it isn't retried on every call.
        again = Fetcher()
        self.assertEqual(community.refresh(self.dir, now=1100 + 25 * 3600, fetch=again)["tyrstats"], "skipped")

    def test_one_failed_part_keeps_its_old_copy(self):
        community.refresh(self.dir, now=1000, fetch=Fetcher())
        sides = community.load(self.dir)["sides"]
        timeout = Fetcher({community.MAPS: fixture("maps_timeout.html")})
        self.assertEqual(community.refresh(self.dir, now=1000 + community.TYRSTATS_GAP, fetch=timeout, force=True)["tyrstats"], "partial")
        cache = community.load(self.dir)
        self.assertEqual(cache["sides"], sides)
        self.assertTrue(any("timed out" in e for e in cache["errors"]))
        self.assertTrue(cache["builds"])

    def test_a_refusal_stops_everything_for_as_long_as_it_asks(self):
        busy = lambda url, wait: urllib.error.HTTPError(url, 429, "Too Many Requests", {"Retry-After": str(wait)} if wait else {}, None)
        community.refresh(self.dir, now=1000, fetch=Fetcher())
        day = 24 * 3600
        for start, wait, hold in ((1000 + 2 * day, None, day), (1000 + 9 * day, 3 * day, 3 * day), (1000 + 30 * day, 90 * day, 7 * day)):
            refused = Fetcher({community.BUILDS: busy(community.BUILDS, wait)})
            community.refresh(self.dir, now=start, fetch=refused)
            self.assertEqual([u for u in refused.asked if u.startswith(community.TYRSTATS)][-1], community.BUILDS)   # nothing after the refusal
            for force in (False, True):
                early = Fetcher(); community.refresh(self.dir, now=start + hold - 60, fetch=early, force=force)
                self.assertFalse([u for u in early.asked if u.startswith(community.TYRSTATS)])
            later = Fetcher(); community.refresh(self.dir, now=start + hold + 60, fetch=later)
            self.assertTrue([u for u in later.asked if u.startswith(community.TYRSTATS)])

    def test_one_copy_asks_tyrstats_for_few_pages_a_week(self):
        fetch, start = Fetcher(), 1_000_000
        for tick in range(14 * 24):   # two weeks, looked at every hour
            community.refresh(self.dir, now=start + tick * 3600, fetch=fetch, force=True)   # with the button pressed each time
        weekly = len([u for u in fetch.asked if u.startswith(community.TYRSTATS)]) / 2
        self.assertLess(weekly, 75)

    def test_bad_shape_is_not_cached(self):
        community.refresh(self.dir, now=1000, fetch=Fetcher())
        odd = Fetcher({community.NEWS: b'{"appnews":{"newsitems":"nope"}}', community.PLAYERS: b"<html>"})
        summary = community.refresh(self.dir, now=1000 + community.MIN_GAP, fetch=odd, force=True)
        self.assertEqual((summary["news"], summary["players"]), ("failed", "failed"))
        cache = community.load(self.dir)
        self.assertEqual((len(cache["news"]), cache["players"]), (2, 853))

    def test_size_cap(self):
        huge = b" " * (community.MAX_BYTES + 1)
        summary = community.refresh(self.dir, now=1000, fetch=Fetcher({community.PLAYERS: huge}))
        self.assertEqual(summary["players"], "failed")
        self.assertIn("3 MB", " ".join(summary["errors"]))

        class Reply:
            def __init__(self, body):
                self.body, self.asked = body, None

            def read(self, size):
                self.asked = size
                return self.body[:size]

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

        reply = Reply(huge + b"more")
        with self.assertRaises(community.BadData):
            community.get(community.PLAYERS, open_url=lambda request, timeout: reply)
        self.assertEqual(reply.asked, community.MAX_BYTES + 1)

    def test_only_listed_https_urls(self):
        seen = []

        def opener(request, timeout):
            seen.append((request.full_url, request.get_header("User-agent"), timeout))
            raise OSError("stop")

        for url in ("https://tyrstats.com/players", "http://tyrstats.com/vehicles", "https://example.com/"):
            with self.assertRaises(community.BadData):
                community.get(url, open_url=opener)
        self.assertEqual(seen, [])
        with self.assertRaises(OSError):
            community.get(community.VEHICLES, open_url=opener)
        self.assertEqual(seen[0][1], f"TyrUpStats/{community.__version__} (personal stats app)")
        self.assertEqual(seen[0][2], 15)
        self.assertTrue(all(u.startswith("https://") for u in community.URLS))
        self.assertNotIn(community.VEHICLES + "?maps=8", community.URLS)
        self.assertNotIn(community.VEHICLES + "?maps=12", community.URLS)
        self.assertEqual(len(community.URLS), 15)

    def test_one_refresh_at_a_time(self):
        inner = []

        def fetch(url):
            if not inner:
                inner.append(community.refresh(self.dir, now=1000, fetch=Fetcher()))
            return Fetcher()(url)

        community.refresh(self.dir, now=1000, fetch=fetch)
        self.assertEqual(inner, [{"busy": True, "errors": []}])
        self.assertEqual(community.refresh(self.dir, now=1000 + community.MIN_GAP, fetch=Fetcher(), force=True)["players"], "fetched")

    def test_damaged_cache_file_reads_as_empty(self):
        (self.dir / "community").mkdir()
        (self.dir / "community" / "news.json").write_text("{not json", encoding="utf-8")
        self.assertEqual(community.load(self.dir)["news"], [])


if __name__ == "__main__":
    unittest.main()
