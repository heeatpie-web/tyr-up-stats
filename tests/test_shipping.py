"""Nothing private may reach the public repository or the installer: your data, or map files we have no permission to pass on."""
import json
import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).parent.parent


class ShippingTest(unittest.TestCase):
    def test_no_private_file_is_tracked(self):
        try:
            tracked = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.splitlines()
        except (OSError, subprocess.CalledProcessError):
            self.skipTest("not a git checkout")
        private = re.compile(r"^data/|(^|/)maps-hd/|\.(replay|db|sqlite\w*|webm|mp4)$|(^|/)\.env$|heightmap", re.I)
        self.assertEqual([f for f in tracked if private.search(f)], [])

    def test_the_installer_only_takes_known_folders(self):
        spec = (ROOT / "tyr-backend.spec").read_text(encoding="utf-8")
        self.assertNotRegex(spec, r"maps-hd|[\"']data[/\"']|\.replay|tyr\.db")
        build = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["build"]
        self.assertEqual({r["from"] for r in build["extraResources"]}, {"build/backend/tyr-backend", "models/paddleocr"})
        self.assertFalse([f for f in build["files"] if not f.startswith("!") and f not in ("electron/**/*", "package.json")])


if __name__ == "__main__":
    unittest.main()
