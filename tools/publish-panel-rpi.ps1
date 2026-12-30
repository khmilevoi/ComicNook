#requires -Version 7.3
# Build the Panel release bundle. -Stage copies it to the private Pi source
# directory, without changing containers, the library or any credentials.
[CmdletBinding()]
param([switch]$Stage, [string]$LibraryProfile, [switch]$NoLibraryProfile)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$project = Split-Path -Parent $PSScriptRoot
$files = @(
  'rpi.toml', 'CREDITS.md',
  'deploy/compose.rpi.yaml', 'deploy/default.conf',
  'sync/client.js', 'sync/server.cjs', 'sync/translation.cjs', 'sync/reviewed.cjs',
  'sync/analysis.cjs', 'sync/preparation.cjs',
  'sync/jev.cjs', 'sync/jev-geometry.cjs', 'sync/jev-review.cjs',
  'sync/jev-layout.cjs', 'sync/jev-layout.py', 'src/analysis/panels.js',
  'public/index.html', 'public/sw.js', 'public/manifest.webmanifest',
  'public/icon-192.png', 'public/icon-512.png', 'public/icon-maskable.png',
  'translation/Dockerfile', 'translation/.dockerignore', 'translation/requirements.txt',
  'translation/reading-order.js', 'translation/order.cjs',
  'translation/worker.py', 'translation/comic_page.py', 'translation/CREDITS.md'
)

Push-Location -LiteralPath $project
try {
  $config = (rpi config show) -join "`n"
  if (!$config.Contains('repo = "/var/tmp/panel-rpi-source/panel.bundle"') -or
      !$config.Contains('compose = "deploy/compose.rpi.yaml"') -or
      !$config.Contains('expose = "private"') -or $config.Contains('hostname =')) {
    throw 'Unexpected rpi destination or exposure'
  }
  $stageRoot = Join-Path $project '.panel-stage'
  if ((Get-Item -LiteralPath $stageRoot -Force -ErrorAction SilentlyContinue).LinkType) {
    throw 'Unexpected staging symlink'
  }
  if ($NoLibraryProfile) {
    if ($PSBoundParameters.ContainsKey('LibraryProfile')) { throw 'Choose only one library profile option' }
    node build.mjs
  } else {
    if (!$PSBoundParameters.ContainsKey('LibraryProfile')) {
      $LibraryProfile = Join-Path $stageRoot 'library-profile'
    }
    if (!$LibraryProfile) { throw 'Missing library profile directory' }
    node build.mjs --profile $LibraryProfile
  }
  # Never capture untracked content, the local Git history, or secrets.
  # Use a fresh, standalone snapshot for each release.
  $nonce = [guid]::NewGuid().ToString('N')
  $repo = Join-Path $stageRoot "rpi-release-$nonce"
  New-Item -ItemType Directory -Path $repo | Out-Null
  git -C $repo init --quiet -b main
  foreach ($file in $files) {
    $src = Get-Item -Force -LiteralPath $file
    if ($src.PSIsContainer -or $src.LinkType -or $src.Directory.LinkType) {
      throw "Expected regular release file $file"
    }
    $dst = Join-Path $repo $file
    [IO.Directory]::CreateDirectory((Split-Path -Parent $dst)) | Out-Null
    [IO.File]::Copy($src.FullName,$dst)
  }
  # Docker needs an existing mount target below the read-only public tree.
  foreach ($target in @('public/library','.secrets')) {
    $mount = Join-Path $repo $target
    New-Item -ItemType Directory -Path $mount | Out-Null
    [IO.File]::WriteAllText((Join-Path $mount '.gitkeep'),'')
    $files += "$target/.gitkeep"
  }
  git -C $repo -c core.autocrlf=false add -f -- $files
  git -C $repo -c user.email=panel@localhost -c user.name=Panel -c commit.gpgsign=false commit --quiet -m 'Panel release'
  $paths = git -C $repo ls-tree -r --name-only HEAD
  if (Compare-Object -CaseSensitive $files $paths) { throw 'Unexpected release contents' }
  $commit = git -C $repo rev-parse HEAD
  $bundle = Join-Path $repo 'panel.bundle'
  git -C $repo bundle create $bundle HEAD refs/heads/main
  git -C $repo bundle verify $bundle
  $digest = (Get-FileHash -LiteralPath $bundle -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Output "Snapshot $commit at $bundle"
  if (!$Stage) { return }

  $options = @('-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=8')
  $check = @'
set -eu
test "$(hostname)" = panelhost
test "$(id -un)" = paneluser
d=/var/tmp/panel-rpi-source
if [ ! -e "$d" ] && [ ! -L "$d" ]; then
  umask 077
  mkdir "$d"
  chgrp rpi-agent "$d"
  chmod 2750 "$d"
fi
test ! -L "$d" && test -d "$d" || exit 1
test "$(stat -c '%U:%G:%a' "$d")" = paneluser:rpi-agent:2750
cd "$d"
test ! -L panel.bundle
if [ -e panel.bundle ]; then
  test -f panel.bundle
  test "$(stat -c '%U:%G:%a' panel.bundle)" = paneluser:rpi-agent:640
fi
'@
  $temp = "incoming-$nonce.bundle"
  ssh @options panelhost.local ($check.Replace("`r",'') + "`ntest ! -e $temp && test ! -L $temp")
  scp @options $bundle "panelhost.local:/var/tmp/panel-rpi-source/$temp"
  $publish = @'
test -f @temp && test ! -L @temp || exit 1
chmod 0640 @temp
test "$(stat -c '%U:%G:%a' @temp)" = paneluser:rpi-agent:640
echo '@digest  @temp' | sha256sum -c -
test "$(git bundle list-heads @temp refs/heads/main)" = '@commit refs/heads/main'
mv -T @temp panel.bundle
stat -c '%n %U:%G %a %s bytes' panel.bundle
'@
  $command = $check + "`n" + $publish.Replace('@temp',$temp).Replace('@digest',$digest).Replace('@commit',$commit)
  ssh @options panelhost.local $command.Replace("`r",'')
} finally {
  Pop-Location
}
