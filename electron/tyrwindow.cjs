'use strict';
// Where Tyr draws on screen, and which of its screens is open, without touching the game.
//
// clientRect: the game's drawing area in physical screen pixels, from Windows itself
// (Tyr often runs in a window, so the HUD isn't where it would be full screen).
// screenState: Tyr's own log names each UI screen it opens; only that one marker is
// read from new log text, and no line is kept.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
// Full path, so a program planted next to the app can't stand in for it.
const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const PROCESS = 'TyrClient-Win64-Shipping';
const SCRIPT = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class TyrWin {
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Rt, B; }
  [StructLayout(LayoutKind.Sequential)] public struct P { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref P p);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
[void][TyrWin]::SetProcessDPIAware()
$p = Get-Process -Name '${PROCESS}' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { 'none'; exit }
$h = $p.MainWindowHandle
if ([TyrWin]::IsIconic($h)) { 'minimised'; exit }
$r = New-Object TyrWin+R; [void][TyrWin]::GetClientRect($h, [ref]$r)
$o = New-Object TyrWin+P; [void][TyrWin]::ClientToScreen($h, [ref]$o)
"$($o.X),$($o.Y),$($r.Rt - $r.L),$($r.B - $r.T),$([int]([TyrWin]::GetForegroundWindow() -eq $h))"
`;

/** { x, y, width, height, front } in physical pixels, or null when Tyr has no visible window. */
function clientRect() {
  return new Promise(done => execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', SCRIPT],
    { windowsHide: true, timeout: 15_000 }, (error, out) => {
      const m = !error && /^(-?\d+),(-?\d+),(\d+),(\d+),([01])/m.exec(String(out));
      done(m ? { x: +m[1], y: +m[2], width: +m[3], height: +m[4], front: m[5] === '1' } : null);
    }));
}

const MARK = 'Applying input config for leaf-most node [';
const MATCH_SCREENS = /^WBP_HUD_GameLayer_C/;
const SCOREBOARD = /^WBP_Scoreboard_PostGame_C/;
const SCAN = /LogTemp: MatchId: ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})|Applying input config for leaf-most node \[([A-Za-z0-9_]+)/g;

/** Follows Tyr.log from its end. read() returns the newest screen name seen since the
 *  last call, or null. Starts over when the game makes a new log. */
function logWatcher(logsDir) {
  const file = path.join(logsDir, 'Tyr.log');
  let offset = null, ino = null, screen = null, pickedMatch = null, shownMatch = null;
  return {
    get screen() { return screen; },
    /** The match a past-match scoreboard on screen shows, from the log; null otherwise. */
    get scoreboardMatch() { return screen && SCOREBOARD.test(screen) ? shownMatch : null; },
    inMatch() { return screen != null && MATCH_SCREENS.test(screen); },
    read() {
      let stat;
      try { stat = fs.statSync(file); } catch { return null; }
      if (offset === null || stat.ino !== ino || stat.size < offset) { ino = stat.ino; offset = offset === null ? Math.max(0, stat.size - 256 * 1024) : 0; }
      if (stat.size === offset) return null;
      const length = Math.min(stat.size - offset, 4 * 1024 * 1024), buffer = Buffer.alloc(length);
      const fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, buffer, 0, length, offset); } finally { fs.closeSync(fd); }
      offset += length;
      const text = buffer.toString('latin1');
      let found = null;
      // Screens in order, plus the match id Tyr logs when a past match is opened from the
      // Battles page: the scoreboard that opens next belongs to that match.
      for (const m of text.matchAll(SCAN)) {
        if (m[1]) { pickedMatch = m[1]; continue; }
        found = screen = m[2];
        if (SCOREBOARD.test(screen)) { shownMatch = pickedMatch; pickedMatch = null; }
        else if (MATCH_SCREENS.test(screen)) { shownMatch = pickedMatch = null; }
        else if (!/^WBP_(Home|BattleHistory)_C/.test(screen)) shownMatch = null;
      }
      return found;
    },
  };
}

module.exports = { clientRect, logWatcher, MATCH_SCREENS, POWERSHELL };
