# Photos from a phone

Status: built and checked in a desktop browser only. Not yet run on a TV.

The package carries a small web service (`app/service/index.js`, declared as
`<tizen:service>` in `app/config.xml`). Home starts it, and it serves one page
on the home network at port 8793.

- On the TV: Settings, Phone shows the address and a six-digit code.
- On the phone: open the address, enter the code once, choose a photo, drag to
  position it, Send to TV. The photo then appears at the end of the Wallpaper
  list and joins rotation.
- The phone prepares every image the TV displays (photo, thumbnail, panel and
  the four materials, using the recipe in `scripts/build-materials.mjs` at
  quarter size). The TV does no blur or pixel analysis.
- Home caches the photo list, so a chosen photo is valid at startup. If the
  service does not answer or a photo was removed, Home returns to a built-in
  wallpaper.
- Turning the setting Off stops the service and hides phone photos. The files
  stay in the package's data folder until the app is removed.

Safety: only private-network addresses are served, the page must be opened by
numeric address, changes need the code (five wrong tries lock sign-in for five
minutes) and the TV-only routes answer loopback alone. Traffic is plain HTTP on
the home network. Up to 40 photos.

On the 2025 Frame Pro (Tizen 10) the service starts with a public certificate
and stays up through Art Mode, but the installed app got no answer from
127.0.0.1. Home therefore tries loopback first and then the TV's own network
address (`FrameDevice.addresses`), remembers the one that answers, and the
service treats a connection from its own address as the TV app. That fallback
is not yet confirmed on the TV.

Checks: `pnpm check:photos` (add a folder argument to keep screenshots).

## Calendar, alerts and evening lights

- Calendar: paste up to four secret iCal addresses (Google, iCloud, Outlook) on
  the phone page. The service reads them every 15 minutes over https and Home
  shows the next three events under the clock. Addresses stay in the service's
  data folder on the TV and are never in the repository. Times without an
  explicit zone are read in the TV's zone. Unverified on the TV: that the
  service runtime can make outbound https requests.
- Weather alerts: the most severe active National Weather Service alert for
  the weather location shows under the date (Settings, Clock).
- Evening lights (Settings, Evening, off by default): once an evening, while
  Home is showing between 8 and 11 pm, sets the Hue scene last chosen from the
  Lights tile.
- Choosing several photos at once on the phone adds them all, centered.

## Dropbox album

Pictures in one Dropbox folder become wallpapers without the phone. Not yet
run against the real Dropbox service or on a TV; the browser check uses a
stand-in folder.

One-time setup by the owner:

1. At dropbox.com/developers/apps choose Create app, Scoped access, App
   folder, and any unique name.
2. On the app's Permissions tab tick `files.metadata.read` and
   `files.content.read`, then Submit.
3. On the Settings tab copy the App key (not the secret).
4. On the TV's phone page, under Dropbox album, paste the key, tap Connect,
   open the link, allow access, and paste the code Dropbox shows.
5. Put pictures in Dropbox under Apps/<the app's name>.

How it works: the service lists the folder every three hours (or on "Check
the folder now"), asks Dropbox for a screen-sized JPEG of each new picture,
and offers them to Home one at a time. Home prepares the wallpaper files with
`assets/prepare.js` only while it is showing and no button has been pressed
for 90 seconds, so navigation is never competing with it. Pictures removed
from the folder are removed from the TV. Manual and album photos share the
40-photo limit. The link is a refresh token kept in the service's data folder.
