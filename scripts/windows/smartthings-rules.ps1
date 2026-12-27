# SmartThings cloud rules that bring the launcher back when the TV shows Samsung TV Plus or Samsung Home.
# For TVs with no "Autorun Last App" where the Home key cannot be reassigned (for example the 2025 Frame on Tizen 10).
# The rules run in SmartThings' cloud and keep running after the token expires. They do not show in the SmartThings app.
# Needs: .local\tv.json (see tv.example.json) and a token from https://account.smartthings.com/tokens
# (Devices, Locations and Rules scopes) saved as .local\smartthings-token.txt. Never commit the token.
#   -Find    list TVs and their ids, to fill in tv.json
#   -Status  show which app SmartThings thinks is in front
#   -Create  create the rules      -Remove  delete them      -List  show them
param([switch]$Find, [switch]$Status, [switch]$List, [switch]$Create, [switch]$Remove)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$cfg = Get-Content (Join-Path $root '.local\tv.json') -Raw | ConvertFrom-Json
$token = (Get-Content (Join-Path $root '.local\smartthings-token.txt') -Raw).Trim()
$h = @{ Authorization = "Bearer $token" }
$api = 'https://api.smartthings.com/v1'
$tv = $cfg.smartthings_device_id; $loc = $cfg.smartthings_location_id
$prefix = 'Frame dashboard:'
function Rules { (Invoke-RestMethod -TimeoutSec 20 -Headers $h "$api/rules?locationId=$loc").items }
function Send($body) { Invoke-RestMethod -TimeoutSec 20 -Method Post -Headers $h -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 20) "$api/rules?locationId=$loc" }

if ($Find) { (Invoke-RestMethod -TimeoutSec 20 -Headers $h "$api/devices").items | Where-Object { $_.deviceTypeName -like '*TV*' } | ForEach-Object { "$($_.label) | device $($_.deviceId) | location $($_.locationId)" }; return }
if ($Status) {
  Invoke-RestMethod -TimeoutSec 20 -Method Post -Headers $h -ContentType 'application/json' -Body '{"commands":[{"component":"main","capability":"refresh","command":"refresh"}]}' "$api/devices/$tv/commands" | Out-Null
  Start-Sleep 4
  $v = (Invoke-RestMethod -TimeoutSec 20 -Headers $h "$api/devices/$tv/status").components.main.tvChannel.tvChannelName
  "In front: $($v.value) (as of $($v.timestamp))"; return
}
if ($Remove) { Rules | Where-Object { $_.name -like "$prefix*" } | ForEach-Object { Invoke-RestMethod -TimeoutSec 20 -Method Delete -Headers $h "$api/rules/$($_.id)?locationId=$loc" | Out-Null; "removed $($_.name)" } }
if ($Create) {
  if (Rules | Where-Object { $_.name -like "$prefix*" }) { throw 'Rules already exist. Run -Remove first.' }
  $front = @{ device = @{ devices = @($tv); component = 'main'; capability = 'tvChannel'; attribute = 'tvChannelName' } }
  $conds = @($cfg.return_from | ForEach-Object { @{ equals = @{ left = $front; right = @{ string = $_ } } } })
  $launch = @{ command = @{ devices = @($tv); commands = @(@{ component = 'main'; capability = 'custom.launchapp'; command = 'launchApp'; arguments = @(@{ string = $cfg.app_id }) }) } }
  $refresh = @{ command = @{ devices = @($tv); commands = @(@{ component = 'main'; capability = 'refresh'; command = 'refresh' }) } }
  # The TV only reports the app in front after a refresh, so one rule polls, waits for the answer, then checks.
  $poll = @{ name = "$prefix refresh the TV, then open the launcher if needed"; actions = @(@{ every = @{ interval = @{ value = @{ integer = 30 }; unit = 'Second' }; actions = @($refresh, @{ sleep = @{ duration = @{ value = @{ integer = 6 }; unit = 'Second' } } }, @{ if = @{ or = $conds; then = @($launch) } }) } }) }
  $events = @($cfg.return_from | ForEach-Object { @{ name = "$prefix open when $_ is in front"; actions = @(@{ if = @{ equals = @{ left = $front; right = @{ string = $_ } }; then = @($launch) } }) } })
  foreach ($r in @($poll) + $events) { $x = Send $r; "created $($x.name)" }
}
if ($List -or $Create -or $Remove) { '--- rules now:'; Rules | ForEach-Object { "$($_.name) | $($_.status)" } }
