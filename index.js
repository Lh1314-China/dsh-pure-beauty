/**
 * dsh-pure-beauty · Host half.
 *
 * The visual layer is the Client module's: wallpapers, panel dressing, sidebar
 * order and icon overrides are all browser-side state. This half owns the one
 * thing a page cannot do — hide the Windows taskbar while this app is
 * full-screen.
 *
 * WHY window hiding and not the registry: the usual trick flips the auto-hide
 * bit in `StuckRects3\Settings`, which is persistent. If the watcher dies hard
 * (Stop-Process, crash, machine sleep) that bit stays flipped and the user is
 * left with a taskbar that refuses to show. Hiding the `Shell_TrayWnd` window
 * is a runtime-only change: Explorer repaints it on its own, so a dead watcher
 * costs nothing and nothing is written to disk or the registry.
 *
 * @module dsh-pure-beauty
 */

import { spawn } from 'node:child_process'

export const name = 'pure-beauty'

/** No Host service is required; the decoration is Client-only. */
export const inject = []

/**
 * The watcher script.
 *
 * Polls twice a second: when the foreground window belongs to this app and
 * covers the whole screen, hide `Shell_TrayWnd` / `Shell_SecondaryTrayWnd`;
 * every other moment show them again. Nothing is persisted, so an unclean exit
 * cannot leave the taskbar hidden.
 */
const WATCHER = `
$ErrorActionPreference = 'SilentlyContinue'

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class PbWin {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr FindWindow(string cls, string name);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
}
"@

Add-Type -AssemblyName System.Windows.Forms
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$sw = $screen.Width
$sh = $screen.Height
$ww = $work.Width
$wh = $work.Height

$SW_HIDE = 0
$SW_SHOW = 5

function Get-Trays {
  $list = New-Object System.Collections.ArrayList
  [void]$list.Add([PbWin]::FindWindow('Shell_TrayWnd', $null))
  # One secondary bar per extra monitor; keeping the list short is fine.
  [void]$list.Add([PbWin]::FindWindow('Shell_SecondaryTrayWnd', $null))
  return $list
}

# WHY this matcher: a plain DeepSeek-or-dsh regex also catches any window whose
# process happens to start with "dsh", and hides the taskbar for it. This app's
# own process name is passed in by the caller, so the check is exact.
$wantNames = $env:PB_TARGET_PROC
if ([string]::IsNullOrWhiteSpace($wantNames)) { $wantNames = 'DeepSeek Harness' }

$hidden = $false

try {
  while ($true) {
    $fullscreen = $false
    $h = [PbWin]::GetForegroundWindow()
    if ($h -ne [IntPtr]::Zero) {
      $r = New-Object PbWin+RECT
      if ([PbWin]::GetWindowRect($h, [ref]$r)) {
        $w = $r.R - $r.L
        $hh = $r.B - $r.T
        # WHY three ways: true full-screen covers the screen, maximized covers
        # the WORK AREA (screen minus taskbar), and a windowed app can still be
        # reported as maximized by IsZoomed. Accepting only the first meant the
        # watcher never fired for a maximized window — the common case.
        $isFull = ($w -ge ($sw - 8) -and $hh -ge ($sh - 8))
        $isMax = ([PbWin]::IsZoomed($h)) -or ($w -ge ($ww - 8) -and $hh -ge ($wh - 8))
        if ($isFull -or $isMax) {
          $procId = 0
          [void][PbWin]::GetWindowThreadProcessId($h, [ref]$procId)
          $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
          if ($p -and $wantNames -contains $p.ProcessName) { $fullscreen = $true }
        }
      }
    }
    if ($fullscreen -ne $hidden) {
      $hidden = $fullscreen
      foreach ($tray in (Get-Trays)) {
        if ($tray -ne [IntPtr]::Zero) {
          [void][PbWin]::ShowWindow($tray, $(if ($hidden) { $SW_HIDE } else { $SW_SHOW }))
        }
      }
    }
    # WHY slower when idle: a 500 ms permanent poll keeps the CPU out of deep
    # idle states. Only the full-screen case needs the fast tick.
    Start-Sleep -Milliseconds $(if ($hidden) { 500 } else { 1500 })
  }
} finally {
  # Showing a window is safe to repeat; hide is the only risky direction.
  foreach ($tray in (Get-Trays)) {
    if ($tray -ne [IntPtr]::Zero) { [void][PbWin]::ShowWindow($tray, $SW_SHOW) }
  }
}
`

let child = null
let stopping = false

/** Start the watcher once; a second call is a no-op. */
function startWatcher() {
  // WHY the `stopping` guard: a quick disable→enable pair used to spawn a
  // second watcher while the first was still dying, and the two fought over
  // ShowWindow. Wait for the previous child's 'exit' before starting again.
  if (child !== null || stopping) return
  try {
    // Hand the exact process name to the script: matching on a regex inside
    // PowerShell is what let any "dsh*" window hide the taskbar.
    // `process.execPath` is the running binary; its basename without `.exe` is
    // what `Get-Process` reports as ProcessName.
    const exeBase = String(process.execPath || '')
      .split(/[\\/]/)
      .pop()
      .replace(/\.exe$/i, '')
    const targetName = exeBase || 'DeepSeek Harness'
    // WHY -EncodedCommand: a plain `-Command` passes the script on the command
    // line, which Windows caps around 32K. Base64 of UTF-16LE sidesteps both the
    // length limit and every quoting rule ("`", "%", newlines) in one go.
    const encoded = Buffer.from(WATCHER, 'utf16le').toString('base64')
    child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: 'ignore', env: { ...process.env, PB_TARGET_PROC: targetName } },
    )
    child.on('exit', () => {
      child = null
      stopping = false
    })
    child.on('error', () => {
      child = null
      stopping = false
    })
  } catch (error) {
    child = null
    stopping = false
  }
}

/** Stop the watcher; the script's `finally` shows the taskbar again. */
function stopWatcher() {
  if (child === null) return
  stopping = true
  try {
    child.kill()
  } catch (error) {
    // Already gone.
  }
  // Explorer repaints its own bars; a killed script cannot leave them hidden
  // because the hide only ever lived in a runtime window, not in a setting.
}

export function apply(ctx) {
  // Decision (2026-12-13): leave it off.
  //
  // The watcher itself works — hiding `Shell_TrayWnd` and showing it again was
  // verified by hand. What it produces is the problem: DSH is not a true
  // full-screen window, so hiding the taskbar uncovers the DESKTOP behind that
  // strip, not the app surface. The result reads as a broken layout rather than
  // a cleaner one.
  //
  // This is a system-level constraint, not a styling one. The code stays so the
  // work is not lost — re-enable by calling startWatcher() here once DSH can
  // take the whole screen (or once a different approach is agreed on, e.g.
  // recolouring the exposed strip).
  if (process.env.PB_TASKBAR_WATCHER === '1') {
    startWatcher()
    if (ctx && typeof ctx.effect === 'function') {
      ctx.effect(() => () => stopWatcher())
    } else if (typeof process.on === 'function') {
      process.once('exit', stopWatcher)
    }
  }
}
