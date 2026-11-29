# Script giai phong Working Set RAM an toan cho Windows (Khong tat ung dung)
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class RamOptimizer {
    [DllImport("psapi.dll")]
    public static extern int EmptyWorkingSet(IntPtr hwProc);
}
"@

$freedCount = 0
Get-Process | ForEach-Object {
    try {
        [void][RamOptimizer]::EmptyWorkingSet($_.Handle)
        $freedCount++
    } catch {}
}

$os = Get-CimInstance Win32_OperatingSystem
$usedPct = [math]::Round((($os.TotalVisibleMemorySize - $os.FreePhysicalMemory) / $os.TotalVisibleMemorySize) * 100, 1)
$freeMB = [math]::Round($os.FreePhysicalMemory / 1024, 0)
Write-Output "✅ [RAM OPTIMIZER] Da thu hoi Working Set tren $freedCount tien trinh. RAM dang dung: $usedPct% (Con trong: ${freeMB} MB)"
