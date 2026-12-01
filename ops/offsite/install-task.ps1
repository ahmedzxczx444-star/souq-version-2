# Adds (or updates) a Windows scheduled task that copies the newest backup to
# this computer every day. If the computer was off at that time, the task runs
# the next time it is on. It runs only as you, while you are signed in, with
# normal rights; no password is stored.
#
#   powershell -ExecutionPolicy Bypass -File ops\offsite\install-task.ps1
#   powershell -ExecutionPolicy Bypass -File ops\offsite\install-task.ps1 -Remove
#
# Before the first use, create the config file described in pull-backup.mjs.
param([string]$At = '14:00', [switch]$Remove)

$ErrorActionPreference = 'Stop'
$name = 'Asuaq Cars off-site backup'

if ($Remove) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
    Write-Output "Removed the task '$name'. The copies already made are kept."
    exit 0
}

$config = Join-Path $env:USERPROFILE 'souq-backups\offsite-config.json'
if (-not (Test-Path $config)) { throw "Create $config first (see pull-backup.mjs)." }

$runner = Join-Path $PSScriptRoot 'run.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$runner`"" `
    -WorkingDirectory (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force `
    -Description 'Copies the newest Asuaq Cars server backup to this computer and verifies it.' | Out-Null
Write-Output "The task '$name' will run every day at $At. To run it now: Start-ScheduledTask -TaskName '$name'"
