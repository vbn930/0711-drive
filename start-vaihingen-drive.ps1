# Optional PowerShell entry point. Under the default Restricted policy, double-click
# start-vaihingen-drive.cmd instead; both run the same launcher.
param(
  [int]$Port = 4173,
  [switch]$Dev
)

$launcher = Join-Path $PSScriptRoot 'start-vaihingen-drive.cmd'
$launcherArgs = @('--port', $Port)
if ($Dev) { $launcherArgs += '--dev' }
& $launcher @launcherArgs
exit $LASTEXITCODE
