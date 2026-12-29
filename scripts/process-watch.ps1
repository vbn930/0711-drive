# Prints the processes that can disturb a measurement, every few seconds, as JSON lines,
# until stdin sends "stop" or closes. Used by display-guard.mjs.
param([int]$EveryMs = 3000)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$names = 'node.exe','cmd.exe','chrome.exe','msedge.exe','firefox.exe','headless_shell.exe','chrome-headless-shell.exe','blender.exe'
$filter = ($names | ForEach-Object { "Name='$_'" }) -join ' or '
# Console.In reads synchronously in Windows PowerShell; the raw stream does not.
$buffer = New-Object byte[] 16
$reader = [Console]::OpenStandardInput().ReadAsync($buffer, 0, $buffer.Length)
while ($true) {
    $list = @(Get-CimInstance Win32_Process -Filter $filter -Property ProcessId,ParentProcessId,Name,CommandLine,KernelModeTime,UserModeTime | ForEach-Object {
      @{pid=$_.ProcessId; parent=$_.ParentProcessId; name=$_.Name; cmd="$($_.CommandLine)"; cpuMs=[long](($_.KernelModeTime + $_.UserModeTime) / 10000)} })
    $row = @{unixTimeMs=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); list=$list}
    [Console]::Out.WriteLine((ConvertTo-Json $row -Compress -Depth 4))
    [Console]::Out.Flush()
    if ($reader.Wait($EveryMs)) { break }
  }
