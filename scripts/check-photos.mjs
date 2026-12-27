// Development only. The phone photo page end to end: sign in with the TV's code,
// prepare and send a photo from a phone-sized browser, then confirm the home
// screen lists it, shows it and drops it again when the phone removes it.
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { openPreview, root } from './browser.mjs';

const require = createRequire(import.meta.url);
const shots = process.argv[2] || '';
const data = mkdtempSync(tmpdir() + '/cleanframe-photos-');
let passed = 0, failed = 0;
const check = (ok, name, detail = '') => { if (ok) passed++; else { failed++; console.log('FAIL ' + name + (detail ? ' (' + detail + ')' : '')); } };
const preview = await openPreview();
// Calendar feeds are stubbed: one timed event in two hours and one all-day event tomorrow.
const feed = { allowed: require(root + 'app/service/calendar.js').allowed, upcoming: (addresses, from, offset, done) => done([
  { title: 'Dentist', start: from + 60000, allDay: false }, { title: 'Trash night', start: new Date(new Date().setHours(24, 0, 0, 0)).getTime(), allDay: true }], 0) };
// A stand-in for the linked Dropbox folder: it holds one picture until the test empties it.
const { readFileSync } = await import('node:fs');
const { Readable } = await import('node:stream');
let folder = [];
const albumStub = { list: done => done(null, folder.slice()), image: (item, pipe, done) => { pipe(Readable.from([readFileSync(root + 'app/assets/wallpapers/' + item.path + '.jpg')])); done(null); } };
const create = port => require(root + 'app/service/index.js').create({ port, host: '127.0.0.1', dataDir: data, origin: preview.baseURL, addresses: ['192.168.0.50'], calendar: feed, album: albumStub });
let service = create(0);
const port = await new Promise((resolve, reject) => service.start((error, value) => error ? reject(error) : resolve(value)));
const base = 'http://127.0.0.1:' + port;
try {
  if (shots) mkdirSync(shots, { recursive: true });
  const tv = await (await fetch(base + '/api/tv')).json();
  check(/^\d{6}$/.test(tv.code) && tv.photos.length === 0, 'The service starts empty with a six-digit code');
  check((await fetch(base + '/api/tv', { headers: { Origin: 'http://example.com' } })).status === 403, 'Another website cannot read the code');
  check((await fetch(base + '/api/photos')).status === 401, 'The photo list needs the code');
  check((await fetch(base + '/api/login', { method: 'POST', body: '{"code":"' + tv.code + '"}' })).status === 403, 'Changes need the page header');

  // Calendar reading: a one-off, a weekly repeat with a skipped date, yearly and monthly all-day repeats, and past events.
  const cal = require(root + 'app/service/calendar.js');
  const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:a', 'SUMMARY:Dentist\\, Bret', 'DTSTART;TZID=America/New_York:20261228T150000', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:b', 'SUMMARY:Trash night', 'DTSTART;TZID=America/New_York:20260105T190000', 'RRULE:FREQ=WEEKLY;BYDAY=MO,TH', 'EXDATE;TZID=America/New_York:20261228T190000', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:c', 'SUMMARY:Birthday', 'DTSTART;VALUE=DATE:20200102', 'RRULE:FREQ=YEARLY', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:d', 'SUMMARY:Old', 'DTSTART:20200101T100000Z', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:f', 'SUMMARY:Ended', 'DTSTART:20261201T140000Z', 'RRULE:FREQ=DAILY;UNTIL=20261215T000000Z', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const read = cal.parse(ics, Date.UTC(2026, 11, 27, 5), -300).sort((a, b) => a.start - b.start).map(e => new Date(e.start - 300 * 60000).toISOString().slice(0, 16) + ' ' + e.title);
  check(JSON.stringify(read) === JSON.stringify(['2026-12-28T15:00 Dentist, Bret', '2026-12-31T19:00 Trash night', '2027-01-02T00:00 Birthday']), 'Calendar repeats, skipped dates and past events are read correctly', JSON.stringify(read));
  check(cal.allowed('https://calendar.google.com/calendar/ical/x/basic.ics') && !cal.allowed('https://example.com/a.ics') && !cal.allowed('http://calendar.google.com/a.ics'), 'Only https addresses on known calendar hosts are accepted');

  const phone = await preview.browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await phone.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack));
  page.on('dialog', dialog => dialog.accept());
  await page.goto(base + '/');
  await page.waitForSelector('#login:not([hidden])');
  await page.fill('#code', tv.code === '000000' ? '111111' : '000000'); await page.click('#signin');
  await page.waitForTimeout(300);
  check(await page.isVisible('#login'), 'A wrong code stays on the sign-in step');
  await page.fill('#code', tv.code); await page.click('#signin');
  await page.waitForSelector('#home:not([hidden])');
  if (shots) await page.screenshot({ path: shots + '/phone-start.png' });
  await page.setInputFiles('#file', root + 'app/assets/wallpapers/lake.jpg');
  await page.waitForSelector('#editor:not([hidden])');
  await page.fill('#name', 'Test <photo>');
  if (shots) await page.screenshot({ path: shots + '/phone-crop.png' });
  await page.click('#send');
  await page.waitForSelector('#list .item', { timeout: 60000 });
  if (shots) await page.screenshot({ path: shots + '/phone-added.png' });
  const listed = (await (await fetch(base + '/api/tv')).json()).photos;
  check(listed.length === 1 && /^u-[a-z0-9]{10}$/.test(listed[0].id) && listed[0].name === 'Test photo', 'The TV lists the new photo with a safe name', JSON.stringify(listed));
  const id = listed[0].id;
  for (const suffix of ['', '-thumb', '-panel', '-field-blur', '-field-frost', '-field-clear', '-study-soft']) {
    const response = await fetch(base + '/p/' + id + suffix + '.jpg');
    const bytes = new Uint8Array(await response.arrayBuffer());
    check(response.status === 200 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.length > 1000, 'Prepared image ' + (suffix || 'photo'));
  }
  check((await fetch(base + '/p/' + id + '/../state.json')).status !== 200, 'Only prepared images are served');

  // Calendar addresses: only known calendar hosts over https are kept.
  await page.fill('#cal', 'https://example.com/private.ics'); await page.click('#calsave');
  await page.waitForFunction(() => /secret iCal/.test(document.querySelector('#calmsg').textContent));
  check((await (await fetch(base + '/api/tv')).json()).events.length === 0, 'An unknown calendar host is refused');
  await page.fill('#cal', 'https://calendar.google.com/calendar/ical/someone/private-0000/basic.ics'); await page.click('#calsave');
  await page.waitForFunction(() => /Saved/.test(document.querySelector('#calmsg').textContent));
  const events = (await (await fetch(base + '/api/tv?tz=-300')).json()).events;
  check(events.length === 2 && events[0].title === 'Dentist', 'The TV receives the next events', JSON.stringify(events));
  // Several photos at once are added without the positioning step.
  await page.setInputFiles('#file', [root + 'app/assets/wallpapers/misty.jpg', root + 'app/assets/wallpapers/cove.jpg']);
  await page.waitForFunction(() => /2 of 2 added/.test(document.querySelector('#msg').textContent), null, { timeout: 90000 });
  check((await (await fetch(base + '/api/tv')).json()).photos.length === 3, 'Two photos chosen together are both added');

  const home = await preview.browser.newPage({ viewport: { width: 1920, height: 1080 } });
  home.on('pageerror', error => errors.push(error.stack.split('\n').slice(0,4).join(' ')));
  await home.goto(preview.baseURL + '/home/?night=0&photos=' + encodeURIComponent(base));
  await home.waitForFunction(() => window.ShoreQA && window.ShoreQA.ready());
  await home.waitForFunction(wanted => { try { window.ShoreQA.look({ wall: wanted }); return true; } catch (error) { return false; } }, id);
  await home.waitForFunction(wanted => window.ShoreQA.ready() && window.ShoreQA.state().wallpaper === wanted, id).catch(() => {});
  const state = await home.evaluate(() => ({ ready: window.ShoreQA.ready(), photo: document.querySelector('img.photo').src, wide: document.querySelector('img.photo').naturalWidth }));
  check(state.ready && state.photo === base + '/p/' + id + '.jpg' && state.wide === 1920, 'Home shows the phone photo', JSON.stringify(state));
  await home.waitForFunction(() => document.querySelectorAll('.cap-event').length === 2, null, { timeout: 30000 }).then(
    () => check(true, 'Home lists the next events'), () => check(false, 'Home lists the next events'));
  check(await home.evaluate(() => /Today\s+\d+:\d\d [ap]m/.test(document.querySelector('.cap-event').textContent) && /Tomorrow/.test(document.querySelectorAll('.cap-event')[1].textContent)), 'Events read Today with a time and Tomorrow');
  if (shots) await home.screenshot({ path: shots + '/tv-home-with-phone-photo.jpg', quality: 88 });
  await home.evaluate(() => { window.ShoreQA.scene('settings'); window.ShoreQA.activate('settings.group.phone'); });
  await home.waitForFunction(code => document.body.textContent.indexOf(code) >= 0, tv.code).then(() => check(true, 'Settings shows the code'), () => check(false, 'Settings shows the code'));
  if (shots) await home.screenshot({ path: shots + '/tv-settings-phone.jpg', quality: 88 });
  const words = await home.evaluate(() => document.querySelector('.appearance').textContent);
  check(/On/.test(words) && words.indexOf('undefined') < 0, 'The switch reads On and Off', words.slice(0, 200));
  await home.evaluate(() => window.ShoreQA.look({ phone: 'off' }));
  await home.waitForFunction(() => document.querySelector('img.photo').src.indexOf('/p/u-') < 0, null, { timeout: 15000 }).then(
    () => check(true, 'Turning the page off returns to a built-in wallpaper'), () => check(false, 'Turning the page off returns to a built-in wallpaper'));
  let stopped = false;
  for (let i = 0; i < 40 && !stopped; i++) { stopped = await fetch(base + '/api/tv').then(() => false, () => true); if (!stopped) await new Promise(resolve => setTimeout(resolve, 100)); }
  check(stopped, 'Turning the page off stops the service');
  service = create(port);
  await new Promise((resolve, reject) => service.start(error => error ? reject(error) : resolve()));
  await home.evaluate(() => window.ShoreQA.look({ phone: 'on' }));
  await home.waitForFunction(wanted => { try { window.ShoreQA.look({ wall: wanted }); return true; } catch (error) { return false; } }, id);
  await home.waitForFunction(() => window.ShoreQA.ready());

  // Album: a picture appears in the linked folder; Home prepares it while idle and it becomes a wallpaper.
  folder = [{ key: 'rev0001', name: 'Forest walk', path: 'forest' }];
  await page.evaluate(() => fetch('/api/dropbox/check', { method: 'POST', headers: { 'X-CleanFrame': '1' } }));
  await home.goto(preview.baseURL + '/home/?night=0&albumidle=0&photos=' + encodeURIComponent(base));
  let albumPhoto = null;
  for (let i = 0; i < 90 && !albumPhoto; i++) { albumPhoto = (await (await fetch(base + '/api/tv')).json()).photos.find(p => p.album); if (!albumPhoto) await new Promise(resolve => setTimeout(resolve, 500)); }
  check(!!albumPhoto && albumPhoto.name === 'Forest walk', 'Home turns a new folder picture into a wallpaper', JSON.stringify(albumPhoto));
  if (albumPhoto) {
    const soft = await fetch(base + '/p/' + albumPhoto.id + '-study-soft.jpg');
    check(soft.status === 200 && (await soft.arrayBuffer()).byteLength > 1000, 'The album wallpaper has its prepared materials');
    check((await (await fetch(base + '/api/tv')).json()).album.length === 0, 'A finished picture is not offered again');
    folder = [];
    await page.evaluate(() => fetch('/api/dropbox/check', { method: 'POST', headers: { 'X-CleanFrame': '1' } }));
    await new Promise(resolve => setTimeout(resolve, 300));
    check(!(await (await fetch(base + '/api/tv')).json()).photos.some(p => p.album), 'Removing the picture from the folder removes its wallpaper');
  }
  await home.evaluate(wanted => window.ShoreQA.look({ wall: wanted }), id).catch(() => {});

  // Some TVs block loopback: with the first address dead, Home must find the service at the next one
  // and load the chosen phone photo from there.
  await home.goto(preview.baseURL + '/home/?night=0&photos=' + encodeURIComponent('http://127.0.0.1:9,' + base));
  await home.waitForFunction(wanted => document.querySelector('img.photo') && document.querySelector('img.photo').src.indexOf(wanted) >= 0 && document.querySelector('img.photo').naturalWidth === 1920, id, { timeout: 20000 }).then(
    () => check(true, 'Home finds the service at a second address and shows the chosen photo'), () => check(false, 'Home finds the service at a second address and shows the chosen photo'));
  // Restart with the service gone: the saved choice must fall back to a built-in wallpaper.
  await home.reload();
  await home.waitForFunction(() => window.ShoreQA && window.ShoreQA.ready());
  check((await home.evaluate(() => document.querySelector('img.photo').src)).indexOf(id) >= 0, 'The choice survives a restart');
  for (let i = 0; i < 3; i++) { const before = await page.locator('#list .item').count(); await page.click('#list .item:last-child button'); await page.waitForFunction(n => document.querySelectorAll('#list .item').length < n, before); }
  check((await (await fetch(base + '/api/tv')).json()).photos.length === 0, 'Removing from the phone clears the TV list');
  await home.reload();
  await home.waitForFunction(() => window.ShoreQA && window.ShoreQA.ready());
  await home.waitForFunction(wanted => document.querySelector('img.photo').src.indexOf(wanted) < 0, id, { timeout: 15000 }).then(
    () => check(true, 'A removed photo falls back to a built-in wallpaper'), () => check(false, 'A removed photo falls back to a built-in wallpaper'));
  check(errors.length === 0, 'No page errors', errors.join('; '));
} finally {
  service.stop(); await preview.close(); rmSync(data, { recursive: true, force: true });
}
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
