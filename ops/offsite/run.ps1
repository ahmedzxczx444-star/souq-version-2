# Runs pull-backup.mjs and shows a message box when it fails, so a problem is
# noticed the same day. Started by the scheduled task (install-task.ps1), or by
# hand:
#   powershell -ExecutionPolicy Bypass -File ops\offsite\run.ps1
# -Quiet leaves the message box out (for tests).
param([switch]$Quiet)

$script = Join-Path $PSScriptRoot 'pull-backup.mjs'
$output = & node $script | Out-String
$code = $LASTEXITCODE
Write-Output $output.Trim()

if ($code -ne 0 -and -not $Quiet) {
    $text = "The daily Asuaq Cars backup copy failed.`n`n$($output.Trim())`n`nSee docs\OPERATIONS-RUNBOOK.md, section 1."
    # 48 = warning icon. The box stays until it is closed.
    (New-Object -ComObject WScript.Shell).Popup($text, 0, 'Asuaq Cars backup', 48) | Out-Null
}
exit $code
