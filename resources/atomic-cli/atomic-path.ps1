# Adds or removes Atomic's terminal folder (resources\atomic-cli, which holds
# atomic.cmd) on this user's PATH. Run by the Windows installer
# (build/installer.nsh): -Add after installing, -Remove on uninstall (not on
# updates). Touches only HKCU\Environment's Path value: every other entry stays,
# %VARIABLES% stay unexpanded and the value keeps its registry kind.
param(
  [Parameter(Mandatory = $true)][string]$Dir,
  [switch]$Add,
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
if ($Add -eq $Remove) { throw 'Pass exactly one of -Add or -Remove.' }
$target = $Dir.TrimEnd('\')
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
try {
  $hasValue = @($key.GetValueNames()) -contains 'Path'
  $current = ''
  $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
  if ($hasValue) {
    $current = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $kind = $key.GetValueKind('Path')
  }
  $entries = @($current -split ';' | Where-Object { $_ -ne '' })
  $present = @($entries | Where-Object { $_.TrimEnd('\') -ieq $target }).Count -gt 0
  if ($Add) {
    if ($present) { return }
    $key.SetValue('Path', (@($entries) + $target) -join ';', $kind)
  } else {
    if (-not $present) { return }
    $kept = @($entries | Where-Object { $_.TrimEnd('\') -ine $target })
    if ($kept.Count -eq 0) { $key.DeleteValue('Path', $false) }
    else { $key.SetValue('Path', $kept -join ';', $kind) }
  }
} finally {
  $key.Close()
}
