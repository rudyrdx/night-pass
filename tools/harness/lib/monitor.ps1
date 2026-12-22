# Prints, as one JSON line per interval, how much of the GPU each process used.
# nvidia-smi cannot say this for desktop cards on Windows ("N/A"), but Windows keeps the counters.
# They are read raw (Get-Counter takes seconds per call), so this costs about 1% of one CPU core.
param([double]$Every = 2)
$ErrorActionPreference = 'SilentlyContinue'
$engine = New-Object Diagnostics.PerformanceCounterCategory 'GPU Engine'
$memory = New-Object Diagnostics.PerformanceCounterCategory 'GPU Process Memory'
$names = @{}
$old = @{}
$self = [Diagnostics.Process]::GetCurrentProcess()
while ($true) {
  $now = @{}
  $use = @{}
  foreach ($d in $engine.ReadCategory()['Utilization Percentage'].Values) {
    # Video decoding and copying run on their own hardware next to the 3D engine.
    if ($d.InstanceName -notmatch '^pid_(\d+)_.*engtype_(3d|compute|graphics)') { continue }
    $id = $Matches[1]
    $now[$d.InstanceName] = $d.Sample
    $before = $old[$d.InstanceName]
    if ($before) {
      $v = [Diagnostics.CounterSample]::Calculate($before, $d.Sample)
      # The card has several engines; a process counts with its busiest one, not with their sum.
      if ($v -gt 0.05 -and $v -gt [double]$use[$id]) { $use[$id] = $v }
    }
  }
  $vram = @{}
  foreach ($d in $memory.ReadCategory()['Dedicated Usage'].Values) {
    if ($d.RawValue -gt 5e7 -and $d.InstanceName -match '^pid_(\d+)_') { $vram[$Matches[1]] = [long]$vram[$Matches[1]] + $d.RawValue }
  }
  if ($old.Count) {
    foreach ($id in $use.Keys) { if (-not $names[$id]) { $names[$id] = (Get-Process -Id $id).ProcessName } }
    $self.Refresh()
    [Console]::Out.WriteLine((@{ use = $use; vram = $vram; names = $names; monitorCpu = $self.TotalProcessorTime.TotalSeconds } | ConvertTo-Json -Compress))
  }
  $old = $now
  Start-Sleep -Milliseconds ([int]($Every * 1000))
}
