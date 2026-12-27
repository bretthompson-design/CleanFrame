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
const create = port => require(root + 'app/service/index.js').create({ port, host: '127.0.0.1', dataDir: data, origin: preview.baseURL, addresses: ['192.168.0.50'] });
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

  const home = await preview.browser.newPage({ viewport: { width: 1920, height: 1080 } });
  home.on('pageerror', error => errors.push(error.stack.split('\n').slice(0,4).join(' ')));
  await home.goto(preview.baseURL + '/home/?night=0&photos=' + encodeURIComponent(base));
  await home.waitForFunction(() => window.ShoreQA && window.ShoreQA.ready());
  await home.waitForFunction(wanted => { try { window.ShoreQA.look({ wall: wanted }); return true; } catch (error) { return false; } }, id);
  await home.waitForFunction(wanted => window.ShoreQA.ready() && window.ShoreQA.state().wallpaper === wanted, id).catch(() => {});
  const state = await home.evaluate(() => ({ ready: window.ShoreQA.ready(), photo: document.querySelector('img.photo').src, wide: document.querySelector('img.photo').naturalWidth }));
  check(state.ready && state.photo === base + '/p/' + id + '.jpg' && state.wide === 1920, 'Home shows the phone photo', JSON.stringify(state));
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

  // Some TVs block loopback: with the first address dead, Home must find the service at the next one
  // and load the chosen phone photo from there.
  await home.goto(preview.baseURL + '/home/?night=0&photos=' + encodeURIComponent('http://127.0.0.1:9,' + base));
  await home.waitForFunction(wanted => document.querySelector('img.photo') && document.querySelector('img.photo').src.indexOf(wanted) >= 0 && document.querySelector('img.photo').naturalWidth === 1920, id, { timeout: 20000 }).then(
    () => check(true, 'Home finds the service at a second address and shows the chosen photo'), () => check(false, 'Home finds the service at a second address and shows the chosen photo'));
  // Restart with the service gone: the saved choice must fall back to a built-in wallpaper.
  await home.reload();
  await home.waitForFunction(() => window.ShoreQA && window.ShoreQA.ready());
  check((await home.evaluate(() => document.querySelector('img.photo').src)).indexOf(id) >= 0, 'The choice survives a restart');
  await page.click('#list .item button');
  await page.waitForFunction(() => !document.querySelector('#list .item'));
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
