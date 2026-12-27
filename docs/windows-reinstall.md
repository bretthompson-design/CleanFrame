# Reinstall after a TV firmware update (Windows)

Written after a 2025 Frame (LS03F) moved from Tizen 9 to Tizen 10 in December 2026. The update switched Developer Mode off and removed the sideloaded launcher. Getting back took one evening the first time. With these steps it should take about ten minutes.

Private values (TV address, certificate profile, package ID, SmartThings ids) live in ignored `.local\tv.json`. Copy `scripts\windows\tv.example.json` there and fill it in once. Tokens, certificate passwords and keys never go in Git.

## What an update can undo

| Symptom | Cause | Fix |
| --- | --- | --- |
| Launcher is missing from the TV | The update removed sideloaded apps | Steps 1 to 3 |
| `redeploy.ps1` says Developer Mode is off | The update reset it | Step 1 |
| Port 26101 closed although Developer Mode is on | The port opens only after a real power cut | Unplug the TV for a full minute |
| TV wakes to Samsung TV Plus | Start Screen Option was reset | Step 5 |
| Launcher no longer comes back by itself | SmartThings rules were deleted, or the TV was re-added to SmartThings with a new device id | Step 4 |

## Steps

1. **Developer Mode.** On the TV open Apps (on some firmware Apps, then App Settings), type `12345` on the remote, set Developer mode to On and enter this PC's address as Host PC IP. It must be the PC's address, not the TV's. Then unplug the TV from the wall for a full minute. Holding the power button is not enough.
2. **Check the PC can see the TV.** `http://TV_IP:8001/api/v2/` should show `"developerMode":"1"` and your PC's address in `developerIP`.
3. **Install.** From the repository folder:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\windows\redeploy.ps1 -Ref origin/phone-photos
   ```

   Use the branch or commit you want on the TV. Leave `-Ref` out to install the files in `app\` as they are. The script checks Developer Mode, the Host PC IP and the port first and tells you which one is wrong. It keeps the package it replaced; `-Rollback` reinstalls that one.

   Use the same certificate profile and package ID as before. A different author certificate cannot update the installed app, and saved preferences would be lost with a new identity. Back up the certificate folder (`%USERPROFILE%\SamsungCertificate`) and `.local\` somewhere private; they are the only parts that cannot be rebuilt from GitHub.
4. **Bring the launcher back after wake (SmartThings).** This firmware has no "Autorun Last App", the Home key cannot be reassigned, and the local remote-control websocket never answered. SmartThings does report the app in front and can open an app, so cloud rules do the job:

   ```powershell
   # Create a 24-hour token at https://account.smartthings.com/tokens (Devices, Locations, Rules)
   # and save it as .local\smartthings-token.txt
   powershell -ExecutionPolicy Bypass -File scripts\windows\smartthings-rules.ps1 -List
   powershell -ExecutionPolicy Bypass -File scripts\windows\smartthings-rules.ps1 -Create
   ```

   The rules keep running after the token expires. They do not appear in the SmartThings app, so `-Remove` (with a fresh token) is the way to turn them off. `-Status` shows which app SmartThings sees in front; if the TV starts waking to a new screen, add that id to `return_from` in `.local\tv.json`, then `-Remove` and `-Create`. `-Find` lists TV device and location ids.
5. **TV settings.** Settings, All Settings, Advanced Features, Start Screen Option: turn off Start with Smart Hub Home and Autorun Samsung TV Plus.

## Measured on the LS03F, Tizen 10

- SmartThings `tvChannel.tvChannelName` holds the app in front, but only updates reliably after a `refresh` command. Art Mode reads `art`, Samsung TV Plus `HEPsqFNie0.tvplusstandalone`, Samsung Home `com.samsung.tv.csfs`.
- `custom.launchapp` `launchApp` opens a sideloaded app by its application id.
- The `switch` attribute and the local `PowerState` stay `on` in Art Mode, so neither can tell a wake from Art Mode.
- With the rules in place the launcher replaced Samsung TV Plus within one to two minutes of it appearing. The delay is the polling interval; SmartThings ran the 30-second rule about once a minute.
- `POST http://TV_IP:8001/api/v2/applications/APP_ID` from the home network opens the launcher at once with no account. An always-on device on the network could use that for a faster return, but it still needs a wake signal, which so far only SmartThings provides.
- `sdb install` and `tizen install` fail on this TV with `download failed[16]`. Pushing the package to a lowercase file name and running `vd_appinstall` works.
- The developer shell is restricted (`applist`, `vd_appinstall`, `was_execute`, `getduid`). The native Home helper in `scripts/native-home` was not attempted.

These are one owner's results on one firmware. Check them on your own TV before relying on them.
