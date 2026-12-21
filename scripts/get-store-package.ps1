# Downloads the Microsoft Store package (.msix) of the latest successful build on main into
#   %USERPROFILE%\OneDrive\Documents\Biz\photobot\packages\<version>\
# ready to upload in Partner Center. Needs the GitHub CLI (winget install GitHub.cli; gh auth login).
# Usage (PowerShell):  .\scripts\get-store-package.ps1        or with -Root <another folder>
param(
  [string]$Root = (Join-Path $env:USERPROFILE 'OneDrive\Documents\Biz\photobot')
)
$ErrorActionPreference = 'Stop'
$repo = 'botwa2000/Photobot-'
$artifact = 'BoniGallery-Store'

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
  throw 'The GitHub CLI is not installed. Run: winget install GitHub.cli  then: gh auth login'
}
$packages = Join-Path $Root 'packages'
New-Item -ItemType Directory -Force -Path $packages | Out-Null

$run = gh run list --repo $repo --workflow build.yml --branch main --status success --limit 1 --json databaseId,number,headSha | ConvertFrom-Json
if (-not $run) { throw "No successful build on main in $repo." }
$run = $run[0]
Write-Host "Latest successful build: #$($run.number) (commit $($run.headSha.Substring(0,7)))"

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("store-" + [guid]::NewGuid())
gh run download $run.databaseId --repo $repo --name $artifact --dir $tmp
$msix = Get-ChildItem $tmp -Filter *.msix -Recurse | Select-Object -First 1
if (-not $msix) { throw "The artifact $artifact has no .msix file." }

$version = if ($msix.BaseName -match '-(\d+\.\d+\.\d+)$') { $Matches[1] } else { "build-$($run.number)" }
$target = Join-Path $packages $version
New-Item -ItemType Directory -Force -Path $target | Out-Null
Copy-Item $msix.FullName $target -Force
Set-Content -Path (Join-Path $target 'build.txt') -Value @(
  "Repository: https://github.com/$repo",
  "Build: #$($run.number)  https://github.com/$repo/actions/runs/$($run.databaseId)",
  "Commit: $($run.headSha)",
  "Downloaded: $(Get-Date -Format s)"
)
Remove-Item $tmp -Recurse -Force
Write-Host "Ready to upload: $(Join-Path $target $msix.Name)"
Invoke-Item $target
