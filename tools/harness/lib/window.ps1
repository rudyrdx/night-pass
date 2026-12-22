# Small Windows helpers for the benchmark window.
#   window.ps1 foreground                 process id of the window that has the keyboard, once
#   window.ps1 watch <seconds>            the same, every 20 ms, printing each change
#   window.ps1 fullscreen                 name of the program the user has in full screen, or nothing
#   window.ps1 raise <process id>         put that process's window above the others WITHOUT giving it the keyboard
param([string]$Action, [int]$Value)
Add-Type -Namespace NP -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int ht, uint flags);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
public struct RECT { public int Left, Top, Right, Bottom; }
'@
function Get-Foreground { $id = 0; [void][NP.Win]::GetWindowThreadProcessId([NP.Win]::GetForegroundWindow(), [ref]$id); $id }
switch ($Action) {
  'foreground' { Get-Foreground }
  'fullscreen' {
    $r = New-Object NP.Win+RECT; [void][NP.Win]::GetWindowRect([NP.Win]::GetForegroundWindow(), [ref]$r)
    $name = (Get-Process -Id (Get-Foreground)).ProcessName
    Add-Type -AssemblyName System.Windows.Forms
    $s = [Windows.Forms.Screen]::PrimaryScreen.Bounds
    # The desktop itself is a full-screen window of explorer.
    if ($name -ne 'explorer' -and $r.Left -le 0 -and $r.Top -le 0 -and $r.Right -ge $s.Width -and $r.Bottom -ge $s.Height) { $name }
  }
  'watch' {
    $last = -1; $clock = [Diagnostics.Stopwatch]::StartNew()
    while ($clock.Elapsed.TotalSeconds -lt $Value) {
      $now = Get-Foreground
      if ($now -ne $last) { "$($clock.ElapsedMilliseconds) $now"; $last = $now }
      Start-Sleep -Milliseconds 20
    }
  }
  'raise' {
    $h = (Get-Process -Id $Value).MainWindowHandle
    # -1 = above everything; 0x53 = keep size and position, do not activate, show.
    $ok = [NP.Win]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 0x53)
    $r = New-Object NP.Win+RECT; [void][NP.Win]::GetWindowRect($h, [ref]$r)
    "$ok $($r.Left),$($r.Top),$($r.Right),$($r.Bottom)"
  }
}
