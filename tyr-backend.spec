# PyInstaller recipe for the Python backend that ships inside the desktop app.
from pathlib import Path

data = Path("vendor/GameData")
# Only what the app shows, plus the licence, all unmodified.
files = [("tyr_tracker/web", "tyr_tracker/web"), ("vendor/community", "vendor/community"),
         ("vendor/tyr_replay", "vendor/tyr_replay"), (str(data / "generated"), str(data / "generated")),
         (str(data / "LICENSE"), str(data)), (str(data / "README.md"), str(data))]
files += [(str(data / "assets/images" / kind), str(data / "assets/images" / kind))
          for kind in ("components", "talents", "ammo", "maps/minimap")]
# The armour meshes the Armor page draws (<code>.glb and <code>-armor.json only, not the large visual models).
vehicles = data / "assets/models/vehicles"
files += [(str(f), str(vehicles)) for f in sorted(vehicles.glob("*-armor.json"))]
files += [(str(f), str(vehicles)) for f in sorted(vehicles.glob("*.glb")) if "-" not in f.stem]
files += [(str(vehicles / f"{tank}-deployed-enter.glb"), str(vehicles)) for tank in ("vtol", "canopener")]   # Ikarus turning into its jet, Arbalest into siege mode

a = Analysis(["backend.py"], pathex=[".", "vendor"], datas=files, hiddenimports=["tyr_replay.decode"], excludes=["tkinter", "numpy", "PIL", "cv2"])
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, exclude_binaries=True, name="tyr-backend", console=True)
COLLECT(exe, a.binaries, a.datas, name="tyr-backend")
