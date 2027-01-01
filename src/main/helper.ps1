# Codriver's Windows helper. It reads one JSON request per line and answers with one JSON line.
# It presses buttons and fills boxes through UI Automation, so the real mouse stays with the person.
param([int]$AppPid = 0)
$ErrorActionPreference = 'Stop'
try {
  [Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
} catch {}

$native = $false
try {
  Add-Type -Namespace Cod -Name U -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct PT { public int x; public int y; }
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(PT p);
[DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
[DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
[DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
'@
  $native = $true
} catch {}

# Without this, a display set to 125% or 150% would put every point in the wrong place.
if ($native) {
  $aware = $false
  try { $aware = [Cod.U]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch {}
  if (-not $aware) { try { [void][Cod.U]::SetProcessDPIAware() } catch {} }
}

$uia = $false
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName WindowsBase
  $uia = $true
} catch {}

$script:field = $null

function Root([int]$x, [int]$y) {
  $p = New-Object 'Cod.U+PT'
  $p.x = $x
  $p.y = $y
  $h = [Cod.U]::WindowFromPoint($p)
  if ($h -eq [IntPtr]::Zero) { return [IntPtr]::Zero }
  return [Cod.U]::GetAncestor($h, 2)
}

function Owner([IntPtr]$h) {
  [uint32]$owner = 0
  [void][Cod.U]::GetWindowThreadProcessId($h, [ref]$owner)
  return [int]$owner
}

function Focus([long]$hwnd) {
  $h = [IntPtr]$hwnd
  if ([Cod.U]::IsIconic($h)) { [void][Cod.U]::ShowWindow($h, 9) }
  $front = [Cod.U]::GetForegroundWindow()
  if ($front -eq $h) { return @{ ok = $true } }
  [uint32]$other = 0
  $theirs = [Cod.U]::GetWindowThreadProcessId($front, [ref]$other)
  $mine = [Cod.U]::GetCurrentThreadId()
  [void][Cod.U]::AttachThreadInput($mine, $theirs, $true)
  $done = [Cod.U]::SetForegroundWindow($h)
  [void][Cod.U]::AttachThreadInput($mine, $theirs, $false)
  if (-not $done) {
    # Windows only lets the process that got the last key press change the front window.
    [Cod.U]::keybd_event(0x12, 0, 1, [UIntPtr]::Zero)
    $done = [Cod.U]::SetForegroundWindow($h)
    [Cod.U]::keybd_event(0x12, 0, 3, [UIntPtr]::Zero)
  }
  return @{ ok = [bool]$done }
}

function Press([int]$x, [int]$y) {
  $script:field = $null
  $pt = New-Object System.Windows.Point($x, $y)
  $el = [System.Windows.Automation.AutomationElement]::FromPoint($pt)
  if ($null -eq $el) { return @{ ok = $false; why = 'nothing there' } }
  if ($el.Current.ProcessId -eq $AppPid) { return @{ ok = $false; why = 'own window' } }
  $hwnd = (Root $x $y).ToInt64()
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $cur = $el
  for ($i = 0; $i -lt 4 -and $null -ne $cur; $i++) {
    $c = $cur.Current
    if ($i -gt 0) {
      # Only climb to a parent that is itself a small control around the point, never to a whole pane.
      $r = $c.BoundingRectangle
      if ($r.IsEmpty -or -not $r.Contains($pt) -or ($r.Width * $r.Height) -gt 240000) { break }
    }
    if ($c.IsEnabled) {
      $p = $null
      $name = [string]$c.Name
      if ($name.Length -gt 60) { $name = $name.Substring(0, 60) }
      if ($cur.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) {
        $p.Invoke()
        return @{ ok = $true; how = 'invoke'; name = $name; hwnd = $hwnd }
      }
      if ($cur.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$p)) {
        $p.Toggle()
        return @{ ok = $true; how = 'toggle'; name = $name; hwnd = $hwnd }
      }
      if ($cur.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) {
        $p.Select()
        return @{ ok = $true; how = 'select'; name = $name; hwnd = $hwnd }
      }
      if ($cur.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) {
        if ($p.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Collapsed) { $p.Expand() } else { $p.Collapse() }
        return @{ ok = $true; how = 'expand'; name = $name; hwnd = $hwnd }
      }
      if ($i -eq 0 -and $c.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and $cur.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) {
        if (-not $p.Current.IsReadOnly) {
          $script:field = $cur
          return @{ ok = $true; how = 'field'; name = $name; hwnd = $hwnd }
        }
      }
    }
    $cur = $walker.GetParent($cur)
  }
  return @{ ok = $false; why = 'no way to press it'; hwnd = $hwnd }
}

function Fill([string]$text) {
  if ($null -eq $script:field) { return @{ ok = $false; why = 'no box' } }
  $p = $null
  if (-not $script:field.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) { return @{ ok = $false; why = 'not a text box' } }
  # Setting the value replaces what is there, which is only the same as typing when the box is empty.
  if ($p.Current.IsReadOnly -or ([string]$p.Current.Value).Length -gt 0 -or $text.Contains("`n")) { return @{ ok = $false; why = 'needs real typing' } }
  $p.SetValue($text)
  return @{ ok = $true }
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim().Length -eq 0) { continue }
  $id = 0
  $r = $null
  try {
    $m = $line | ConvertFrom-Json
    $id = $m.id
    switch ($m.op) {
      'hello' { $r = @{ ok = $true; native = $native; uia = $uia } }
      'front' { $r = @{ ok = $true; hwnd = [Cod.U]::GetForegroundWindow().ToInt64() } }
      'at' { $r = @{ ok = $true; hwnd = (Root $m.x $m.y).ToInt64() } }
      'focus' { $r = Focus $m.hwnd }
      'click' { $r = Press $m.x $m.y }
      'type' { $r = Fill ([string]$m.text) }
      default { $r = @{ ok = $false; why = 'unknown request' } }
    }
  } catch {
    $r = @{ ok = $false; why = [string]$_.Exception.Message }
  }
  $r.id = $id
  [Console]::Out.WriteLine(($r | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}
