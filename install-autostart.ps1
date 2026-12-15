# Registers the Tool Room Manager to start automatically after Windows logon/restart.
# Run once from an elevated PowerShell window:
#   powershell -ExecutionPolicy Bypass -File .\install-autostart.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$bat = Join-Path $root 'start.bat'

if (-not (Test-Path $bat)) {
  throw "start.bat not found at $bat"
}

$taskName = 'Tool Room Manager'
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$bat`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable

$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
  -Settings $settings -Principal $principal -Force | Out-Null

Write-Host "Registered scheduled task: $taskName"
Write-Host "It will start $bat at every logon and retry up to 5 times if it stops."
Write-Host "To remove it: Unregister-ScheduledTask -TaskName '$taskName' -Confirm:`$false"
