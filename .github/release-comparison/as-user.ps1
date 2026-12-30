# Runs one part of the comparison as an ordinary user made for this job, and ends with its exit code:
# Windows PowerShell (5.1): its commands for local users are its own.
#   as-user.ps1 -Kind cross|surface|pcf|controls|proof -Part <part>/<parts>
# A hosted runner's own account is the machine's built-in Administrator, whose access lists Windows writes in another way and the plugin reads by
# another program; the reviewed differences are those of an ordinary account, as makers have. The password is drawn here, is used for this one start, and is never
# printed or kept: the user and the machine are gone when the job ends.
param([Parameter(Mandatory)][string]$Kind, [Parameter(Mandatory)][string]$Part)
$ErrorActionPreference = 'Stop'
$repo = (Get-Location).Path
New-Item -ItemType Directory -Force $env:COMPARISON_ROOT | Out-Null
$name = 'comparison'
$secret = [System.Security.SecureString]::new()
foreach ($c in ('aA1!' + [guid]::NewGuid().ToString('N')).ToCharArray()) { $secret.AppendChar($c) }
New-LocalUser -Name $name -Password $secret -AccountNeverExpires | Out-Null
Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $name
# What is made in these folders from now on is the user's to change, as a maker's own folders are.
foreach ($folder in $env:COMPARISON_ROOT, $repo) { icacls $folder /grant "${name}:(OI)(CI)F" /T /C /Q | Out-Null; if ($LASTEXITCODE) { throw "icacls $folder ended $LASTEXITCODE" } }
git config --system --add safe.directory '*'
$tool = Join-Path $repo $env:TOOL
$arguments = @(switch ($Kind) {
    'cross' { "cross-version.js", '--shard', $Part }
    'surface' { 'surface.js', '--plugin', 'model-apps', '--shard', $Part }
    'pcf' { 'surface.js', '--plugin', 'pcf', '--shard', $Part }
    'controls' { 'controls.js' }
    # What a change of the tool runs: all but the recordings of whole commands.
    'proof' { 'controls.js', '--only', 'rules,cells,witness' }
})
$arguments = @("$tool\$($arguments[0])") + @($arguments | Select-Object -Skip 1) + @('--head', $env:HEAD, '--jobs', '4')
$node = (Get-Command node).Source
# A start under another account takes that account's environment, so what the tool needs is set in the script it runs.
$script = @"
`$env:COMPARISON_ROOT = '$env:COMPARISON_ROOT'
`$env:POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT = '1'; `$env:POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT = '1'
`$env:PATH = '$(Split-Path $node);$((Split-Path (Get-Command git).Source));$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0'
Write-Output "account: `$(whoami), `$((whoami /user /fo csv /nh) -replace '.*-(\d+)"$', 'ends in -`$1')"
& '$node' $(($arguments | ForEach-Object { "'$_'" }) -join ' ')
exit `$LASTEXITCODE
"@
$file = Join-Path $env:COMPARISON_ROOT 'part.ps1'
Set-Content $file $script -Encoding utf8
$logs = Join-Path $env:COMPARISON_ROOT 'part'
$started = Start-Process (Get-Process -Id $PID).Path -ArgumentList '-NoProfile', '-NonInteractive', '-File', $file -Credential ([pscredential]::new($name, $secret)) -LoadUserProfile -WorkingDirectory $env:COMPARISON_ROOT -RedirectStandardOutput "$logs.out.txt" -RedirectStandardError "$logs.err.txt" -NoNewWindow -PassThru
$null = $started.Handle   # without it, Windows PowerShell has no exit code to give
# Before the job's own time is up: then what was recorded is still kept, and the part says that it is not whole.
$ended = $started.WaitForExit(50 * 60 * 1000)
if (-not $ended) { taskkill /PID $started.Id /T /F | Out-Null }
Get-Content "$logs.err.txt", "$logs.out.txt"
if (-not $ended) { Write-Output 'INCOMPLETE: this part did not end in 50 minutes'; exit 2 }
exit $started.ExitCode
