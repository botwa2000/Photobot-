# Black-box Windows UI driver for test/real-click.js.
# Finds controls through Windows UI Automation (the accessibility interface screen
# readers use) and clicks them with the REAL mouse cursor (SendInput), so every click
# travels the same path as a person's: Windows -> BoniGallery's UI thread -> the page.
# Nothing inside BoniGallery is hooked or injected.
#
#   ui.ps1 -ProcessId 123 -Action find  -Name "Settings"
#   ui.ps1 -ProcessId 123 -Action click -Name "Recognise people and suggest tags"
#   ui.ps1 -ProcessId 123 -Action wheel -Name "Photos" -Count 40
#   ui.ps1 -ProcessId 123 -Action front
#   ui.ps1 -Action shot -Path C:\x.png
#   ui.ps1 -Action clipboard          (prints the clipboard length)
#   ui.ps1 -Action clearclipboard
param(
  [int]$ProcessId = 0,
  [Parameter(Mandatory = $true)][string]$Action,
  [string]$Name = '',
  [string]$Path = '',
  [int]$Count = 1,
  [string]$Type = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Native {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
  public const uint LEFTDOWN = 0x0002, LEFTUP = 0x0004, WHEEL = 0x0800;
}
'@
[Native]::SetProcessDPIAware() | Out-Null
$A = [System.Windows.Automation.AutomationElement]

function Out-Json($o) { $o | ConvertTo-Json -Compress -Depth 4 }

function Get-MainWindow {
  $cond = New-Object System.Windows.Automation.PropertyCondition($A::ProcessIdProperty, $ProcessId)
  for ($i = 0; $i -lt 40; $i++) {
    foreach ($w in $A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)) {
      if ($w.Current.Name -like '*BoniGallery*' -and $w.Current.BoundingRectangle.Width -gt 200) { return $w }
    }
    Start-Sleep -Milliseconds 250
  }
  throw "BoniGallery window of process $ProcessId not found"
}

function Find-Control([string]$name) {
  $win = Get-MainWindow
  # Chromium builds its accessibility tree when a UI Automation client first asks, so retry.
  for ($i = 0; $i -lt 60; $i++) {
    $all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $best = $null
    foreach ($e in $all) {
      $n = $e.Current.Name
      if (-not $n) { continue }
      if ($n -eq $name -or $n -like "$name *" -or $n -like "$name") {
        $r = $e.Current.BoundingRectangle
        if ($Type -and $e.Current.ControlType.ProgrammaticName -notmatch "^ControlType\.($Type)$") { continue }
        if ($e.Current.IsOffscreen) {
          # Below the visible part of the page: scroll it into view like a person would.
          try { $e.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView(); Start-Sleep -Milliseconds 400 } catch { }
          $r = $e.Current.BoundingRectangle
        }
        if ($r.Width -gt 0 -and $r.Height -gt 0 -and -not $e.Current.IsOffscreen) {
          if (-not $best -or $n -eq $name) { $best = $e }
          if ($n -eq $name) { break }
        }
      }
    }
    if ($best) { return $best }
    Start-Sleep -Milliseconds 250
  }
  throw "Control '$name' not found"
}

function Toggle-Of($e) {
  try { return [string]$e.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState } catch { return '' }
}
function Rect-Of($e) {
  $r = $e.Current.BoundingRectangle
  @{ name = $e.Current.Name; type = $e.Current.ControlType.ProgrammaticName; x = [int]($r.X + $r.Width / 2); y = [int]($r.Y + $r.Height / 2); w = [int]$r.Width; h = [int]$r.Height; toggle = (Toggle-Of $e) }
}

switch ($Action) {
  'front' {
    $w = Get-MainWindow
    $h = [IntPtr]$w.Current.NativeWindowHandle
    [Native]::ShowWindow($h, 3) | Out-Null  # maximized, as most people use it
    [Native]::SetForegroundWindow($h) | Out-Null
    $r = $w.Current.BoundingRectangle
    Out-Json @{ ok = $true; x = $r.X; y = $r.Y; w = $r.Width; h = $r.Height }
  }
  'find' { Out-Json (Rect-Of (Find-Control $Name)) }
  'click' {
    $p = Rect-Of (Find-Control $Name)
    [Native]::SetCursorPos($p.x, $p.y) | Out-Null
    Start-Sleep -Milliseconds 80
    [Native]::mouse_event([Native]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 60
    [Native]::mouse_event([Native]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
    $p.clickedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    Out-Json $p
  }
  'wheel' {
    $p = Rect-Of (Find-Control $Name)
    [Native]::SetCursorPos($p.x, $p.y) | Out-Null
    for ($i = 0; $i -lt $Count; $i++) {
      [Native]::mouse_event([Native]::WHEEL, 0, 0, -360, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 120
    }
    Out-Json $p
  }
  'shot' {
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
    $bmp.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    Out-Json @{ ok = $true; w = $b.Width; h = $b.Height }
  }
  'clipboard' { $t = Get-Clipboard -Raw; Out-Json @{ chars = if ($t) { $t.Length } else { 0 } } }
  'clearclipboard' { Set-Clipboard -Value ' '; Out-Json @{ ok = $true } }
  default { throw "unknown action $Action" }
}
