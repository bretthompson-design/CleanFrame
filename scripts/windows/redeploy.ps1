# Build, sign and install the launcher on the TV from a Windows PC.
# Reads private values from .local\tv.json (see scripts\windows\tv.example.json). Nothing private is stored here.
#   powershell -ExecutionPolicy Bypass -File scripts\windows\redeploy.ps1                # current files in app\
#   powershell -ExecutionPolicy Bypass -File scripts\windows\redeploy.ps1 -Ref origin/phone-photos
#   powershell -ExecutionPolicy Bypass -File scripts\windows\redeploy.ps1 -Rollback      # reinstall the previous package
param([string]$Ref = '', [switch]$Rollback, [switch]$NoLaunch)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$cfgPath = Join-Path $root '.local\tv.json'
if (-not (Test-Path $cfgPath)) { throw "Missing $cfgPath. Copy scripts\windows\tv.example.json there and fill it in." }
$cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
$env:Path = "$($cfg.sdk_tools);$($cfg.sdk_tools)\ide\bin;$env:Path"
$target = "$($cfg.tv_ip):26101"
$dist = Join-Path $root 'dist'
$build = Join-Path $dist 'build-current'
$prev = Join-Path $dist 'build-previous'
$wgt = Join-Path $build 'CleanFrame.wgt'

function Test-Port($port) { $c = New-Object Net.Sockets.TcpClient; try { $r = $c.BeginConnect($cfg.tv_ip, $port, $null, $null); return ($r.AsyncWaitHandle.WaitOne(2500) -and $c.Connected) } finally { $c.Close() } }

# 1. Is the TV ready? These are the two things a firmware update resets.
$info = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 8 "http://$($cfg.tv_ip):8001/api/v2/").Content | ConvertFrom-Json
if ($info.device.developerMode -ne '1') { throw 'Developer Mode is OFF on the TV. Apps > type 12345 > Developer mode On > Host PC IP = this PC. Then unplug the TV for a minute.' }
$mine = @(Get-NetIPAddress -AddressFamily IPv4 | ForEach-Object IPAddress)
if ($mine -notcontains $info.device.developerIP) { throw "The TV's Host PC IP is $($info.device.developerIP), which is not this PC ($($mine -join ', ')). Fix it under Apps > 12345, then unplug the TV for a minute." }
if (-not (Test-Port 26101)) { throw 'Developer Mode is on but port 26101 is closed. Unplug the TV from the wall for a full minute (a remote restart is not enough).' }

if ($Rollback) {
  $wgt = Join-Path $prev 'CleanFrame.wgt'
  if (-not (Test-Path $wgt)) { throw "No previous package at $wgt." }
} else {
  # 2. Stage the source without touching the working copy.
  if (Test-Path $build) { if (Test-Path $prev) { Remove-Item $prev -Recurse -Force }; Move-Item $build $prev }
  New-Item -ItemType Directory $build | Out-Null
  if ($Ref) {
    $tar = Join-Path $dist 'app.tar'
    git -C $root archive --format=tar -o $tar $Ref app; if ($LASTEXITCODE) { throw "git archive failed for $Ref" }
    $stage = Join-Path $dist 'stage'; if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }; New-Item -ItemType Directory $stage | Out-Null
    tar -xf $tar -C $stage; Remove-Item $tar
    Copy-Item (Join-Path $stage 'app\*') $build -Recurse; Remove-Item $stage -Recurse -Force
  } else { Copy-Item (Join-Path $root 'app\*') $build -Recurse }

  # 3. Apply this TV's identity. A packaged service must share the package ID.
  $manifest = Join-Path $build 'config.xml'
  $xml = [IO.File]::ReadAllText($manifest)
  $m = [regex]::Match($xml, '<tizen:application\b[^>]*\bid="(?<app>(?<pkg>[A-Za-z0-9]{10})\.[^"]+)"')
  if (-not $m.Success) { throw 'No tizen:application id in config.xml.' }
  $xml = $xml.Replace($m.Groups['app'].Value, $cfg.app_id).Replace('package="' + $m.Groups['pkg'].Value + '"', 'package="' + $cfg.package_id + '"').Replace($m.Groups['pkg'].Value + '.', $cfg.package_id + '.')
  [IO.File]::WriteAllText($manifest, $xml)

  # 4. Optional Hue key for the Lights tile.
  $hue = Join-Path $build 'assets\hue.js'
  if ($cfg.hue_key_file -and (Test-Path $hue) -and (Test-Path $cfg.hue_key_file)) {
    $key = (Get-Content $cfg.hue_key_file -Raw).Trim()
    [IO.File]::WriteAllText($hue, [IO.File]::ReadAllText($hue).Replace('__HUE_KEY__', $key))
  }

  # 5. Sign with the certificate profile.
  cmd /c "tizen.bat package -t wgt -s $($cfg.profile) -- `"$build`"" | Select-Object -Last 1
  if (-not (Test-Path $wgt)) { throw 'Packaging failed: no .wgt produced. Check the certificate profile.' }
}

# 6. Install. 'sdb install' and 'tizen install' fail on some TVs; an explicit push to a lowercase name works.
sdb.exe connect $cfg.tv_ip | Out-Null
$remote = '/home/owner/share/tmp/sdk_tools/launcher.wgt'
sdb.exe -s $target push $wgt $remote | Select-Object -Last 1
$out = sdb.exe -s $target shell 0 vd_appinstall $cfg.package_id $remote
$out | Select-Object -Last 2
if (-not ($out -match 'install completed')) { throw 'Install did not complete. Output is above.' }
if (-not $NoLaunch) { sdb.exe -s $target shell 0 was_execute $cfg.app_id | Select-Object -Last 2 }
'Done. Previous package (for -Rollback): ' + $prev
