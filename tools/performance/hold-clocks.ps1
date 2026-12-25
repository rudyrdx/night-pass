# Keeps an NVIDIA card at its working clocks until the input closes. Left alone, the driver may keep the card at a third
# of its speed while a browser draws, and may change its mind in the middle of a measurement. While a program has a CUDA
# context open it does neither. No work is sent to the card, no setting is changed, and it ends with this process.
$ErrorActionPreference = 'Stop'
Add-Type -Namespace NightPass -Name Cuda -MemberDefinition @'
[DllImport("nvcuda.dll")] public static extern int cuInit(uint flags);
[DllImport("nvcuda.dll")] public static extern int cuDeviceGet(out int device, int ordinal);
[DllImport("nvcuda.dll")] public static extern int cuCtxCreate_v2(out IntPtr context, uint flags, int device);
[DllImport("nvcuda.dll")] public static extern int cuCtxDestroy_v2(IntPtr context);
'@
$device = 0
$context = [IntPtr]::Zero
$failed = [NightPass.Cuda]::cuInit(0)
if (-not $failed) { $failed = [NightPass.Cuda]::cuDeviceGet([ref]$device, 0) }
# 4: the waiting processor sleeps instead of spinning.
if (-not $failed) { $failed = [NightPass.Cuda]::cuCtxCreate_v2([ref]$context, 4, $device) }
if ($failed) { [Console]::Error.WriteLine("no CUDA context: error $failed"); exit 1 }
[Console]::Out.WriteLine('held')
[Console]::Out.Flush()
$null = [Console]::In.ReadToEnd()
$null = [NightPass.Cuda]::cuCtxDestroy_v2($context)
