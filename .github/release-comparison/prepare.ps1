# Before a part or the judge of the comparison runs in CI: where it works, and the commits it compares. HEAD is the version under test.
# A full commit id only: a branch could move between two parts, and the value is written into a script (as-user.ps1).
if ($env:HEAD -notmatch '^[0-9a-f]{40}$') { throw "give the whole commit id, 40 characters, not '$env:HEAD'" }
# A short folder on the drive of the checkout: some paths are long, and one version's folder is named from another's.
"COMPARISON_ROOT=$((Get-Item $PWD).PSDrive.Root)r" >> $env:GITHUB_ENV
$versions = Get-Content "$PSScriptRoot/released.json" -Raw | ConvertFrom-Json
git fetch --no-tags --depth=1 origin $versions.released.commit $versions.before.commit $versions.witness.accepts $versions.witness.refuses $versions.witness.fixed $env:HEAD
if ($LASTEXITCODE) { throw 'a commit could not be fetched' }