// Phone photo page: a small web server inside the TV app's package.
//
// The home screen starts this service. A phone on the home network opens
// http://<tv address>:8793, enters the six-digit code shown on the TV, and can
// then add or remove wallpapers. The phone prepares every image the home screen
// needs (photo, thumbnail and the pre-blurred materials), so the TV never
// analyses or blurs pixels.
//
// Callers:
//   phone   - private-network address plus a session cookie from the code
//   TV app  - loopback address only (/api/tv, /p/ images)
// Everything else is refused. Old-Node syntax only: this runs in the TV's
// service runtime as well as in Node for tests (scripts/check-photos.mjs).
'use strict';
var http = require('http');
var fs = require('fs');
var path = require('path');
var os = require('os');
var crypto = require('crypto');
var calendar = require('./calendar.js');
var dropbox = require('./dropbox.js');

var PORT = 8793;
var MAX_PHOTOS = 40;
var MAX_BODY = 14 * 1024 * 1024;
var MAX_FILE = 3 * 1024 * 1024;
var FILES = { main: '', thumb: '-thumb', panel: '-panel', blur: '-field-blur', frost: '-field-frost', clear: '-field-clear', soft: '-study-soft' };
var VEILS = [.12, .20, .30, .36, .44, .50];
var COOKIE = 'cf_sid';
var LOCK_AFTER = 5;
var LOCK_MS = 5 * 60 * 1000;

function log() {
  try { console.log.apply(console, ['[CleanFrame.Photos]'].concat(Array.prototype.slice.call(arguments))); } catch (e) { /* never throw */ }
}
function sha(text) { return crypto.createHash('sha256').update(String(text)).digest('hex'); }
function loopback(address) { return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'; }
function bare(address) { return String(address || '').replace(/^::ffff:/, ''); }
// The TV app may have to call the TV's own network address: some firmware blocks loopback for apps.
// A connection whose two ends carry one address comes from this machine.
function sameMachine(socket) { return loopback(socket.remoteAddress) || (!!socket.remoteAddress && bare(socket.remoteAddress) === bare(socket.localAddress)); }
function privateAddress(address) {
  var a = String(address || '').replace(/^::ffff:/, '');
  return loopback(address) || /^10\./.test(a) || /^192\.168\./.test(a) || /^172\.(1[6-9]|2\d|3[01])\./.test(a) || /^169\.254\./.test(a) || /^f[cd][0-9a-f]{2}:/i.test(a) || /^fe80:/i.test(a);
}
function lanAddresses() {
  var out = [], all = {};
  try { all = os.networkInterfaces() || {}; } catch (e) { /* unavailable */ }
  Object.keys(all).forEach(function (name) {
    (all[name] || []).forEach(function (entry) {
      if (entry && !entry.internal && (entry.family === 'IPv4' || entry.family === 4) && privateAddress(entry.address)) out.push(entry.address);
    });
  });
  return out;
}
function cleanName(value) {
  return String(value === null || value === undefined ? '' : value).replace(/[\u0000-\u001f\u007f<>"&]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 32) || 'My photo';
}
function pick(value, allowed, fallback) { return allowed.indexOf(value) >= 0 ? value : fallback; }
function cleanMeta(meta) {
  meta = meta && typeof meta === 'object' ? meta : {};
  var ut = meta.ut && typeof meta.ut === 'object' ? meta.ut : {};
  return { tone: pick(meta.tone, ['light', 'dark'], 'light'),
    ut: { tr: pick(ut.tr, ['light', 'mist'], 'mist'), br: pick(ut.br, ['light', 'mist'], 'mist') },
    frostVeil: pick(Number(meta.frostVeil), VEILS, .30) };
}

function create(options) {
  options = options || {};
  var port = options.port === undefined ? PORT : options.port;
  var packageId = options.packageId || 'nClrkHome1';
  var allowedOrigin = options.origin || null;   // preview and tests only
  var dataDir = null, state = { code: null, sessions: [], photos: [], calendars: [], dropbox: null, skipped: {} }, server = null;
  // Album: pictures from a linked folder. The TV app turns each new one into a wallpaper while it is idle.
  var album = { items: [], at: 0, busy: false, error: '', source: null, linking: null };
  var agenda = { events: [], at: 0, busy: false, failed: 0, offset: 0 };
  var failures = 0, lockedUntil = 0, page = null, sockets = [];

  function chooseDataDir() {
    var candidates = [], home = process.env.HOME, i;
    if (options.dataDir) candidates.push(options.dataDir);
    else {
      candidates.push('/opt/usr/home/owner/apps_rw/' + packageId + '/data/photos');
      if (home) candidates.push(path.join(home, 'apps_rw', packageId, 'data', 'photos'));
    }
    for (i = 0; i < candidates.length; i++) {
      try {
        mkdirs(candidates[i]);
        fs.writeFileSync(path.join(candidates[i], '.probe'), 'ok');
        fs.unlinkSync(path.join(candidates[i], '.probe'));
        return candidates[i];
      } catch (e) { log('data folder not usable: ' + candidates[i] + ' (' + e.message + ')'); }
    }
    return null;
  }
  function mkdirs(dir) {
    if (fs.existsSync(dir)) return;
    mkdirs(path.dirname(dir));
    try { fs.mkdirSync(dir); } catch (e) { if (!fs.existsSync(dir)) throw e; }
  }
  function load() {
    try {
      var saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
      if (saved && typeof saved === 'object') {
        if (/^\d{6}$/.test(saved.code)) state.code = saved.code;
        if (Array.isArray(saved.sessions)) state.sessions = saved.sessions.filter(function (s) { return /^[0-9a-f]{64}$/.test(s); }).slice(-20);
        if (Array.isArray(saved.calendars)) state.calendars = saved.calendars.map(calendar.allowed).filter(Boolean).slice(0, 4);
        if (Array.isArray(saved.photos)) state.photos = saved.photos.filter(function (p) {
          return p && /^u-[a-z0-9]{10}$/.test(p.id) && fs.existsSync(path.join(dataDir, p.id + '.jpg'));
        }).map(function (p) { var m = cleanMeta(p); return { id: p.id, name: cleanName(p.name), tone: m.tone, ut: m.ut, frostVeil: m.frostVeil, album: /^[0-9a-zA-Z]{1,40}$/.test(p.album || '') ? p.album : undefined }; });
        if (saved.dropbox && /^[a-z0-9]{8,40}$/.test(saved.dropbox.key || '') && typeof saved.dropbox.refresh === 'string') state.dropbox = { key: saved.dropbox.key, refresh: saved.dropbox.refresh.slice(0, 400) };
        if (saved.skipped && typeof saved.skipped === 'object') state.skipped = saved.skipped;
      }
    } catch (e) { /* first run */ }
    if (!state.code) { state.code = String(100000 + crypto.randomBytes(4).readUInt32BE(0) % 900000); save(); }
  }
  function save() {
    var file = path.join(dataDir, 'state.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify(state));
    fs.renameSync(file + '.tmp', file);
  }

  function send(res, status, body, type, extra) {
    var headers = { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    Object.keys(extra || {}).forEach(function (k) { headers[k] = extra[k]; });
    if (typeof body !== 'string' && !Buffer.isBuffer(body)) body = JSON.stringify(body);
    res.writeHead(status, headers);
    res.end(body);
  }
  function cookie(req) {
    var parts = String(req.headers.cookie || '').split(';'), i, j;
    for (i = 0; i < parts.length; i++) {
      j = parts[i].indexOf('=');
      if (j > 0 && parts[i].slice(0, j).trim() === COOKIE) return parts[i].slice(j + 1).trim();
    }
    return '';
  }
  function signedIn(req) { var value = cookie(req); return !!value && state.sessions.indexOf(sha(value)) >= 0; }
  function readBody(req, res, done) {
    var chunks = [], size = 0, over = false;
    req.on('data', function (chunk) {
      size += chunk.length;
      if (size > MAX_BODY) { if (!over) { over = true; send(res, 413, { error: 'That photo is too large.' }); } return; }
      chunks.push(chunk);
    });
    req.on('end', function () {
      if (over) return;
      try { done(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { send(res, 400, { error: 'Bad request.' }); }
    });
  }
  // Calendar events are read in the background and served from memory; the TV app says which zone it is in.
  function refreshAgenda(offset, force) {
    if (isFinite(offset)) agenda.offset = offset;
    if (agenda.busy || (!force && Date.now() - agenda.at < 15 * 60000)) return;
    if (!state.calendars.length) { agenda.events = []; agenda.at = Date.now(); agenda.failed = 0; return; }
    agenda.busy = true;
    (options.calendar || calendar).upcoming(state.calendars, Date.now(), agenda.offset, function (events, failed) {
      agenda.busy = false; agenda.at = Date.now(); agenda.failed = failed;
      if (failed < state.calendars.length || !agenda.events.length) agenda.events = events;
    });
  }
  function currentEvents() { var now = Date.now(); return agenda.events.filter(function (e) { return e.start + (e.allDay ? 86400000 : 3600000) > now; }).slice(0, 3); }
  function albumSource() {
    if (options.album) return options.album;
    if (!state.dropbox) return null;
    if (!album.source) album.source = dropbox.create(state.dropbox);
    return album.source;
  }
  function albumDone(key) { return state.photos.some(function (p) { return p.album === key; }); }
  function albumPending() { return state.photos.length >= MAX_PHOTOS ? [] : album.items.filter(function (item) { return !albumDone(item.key) && !state.skipped[item.key]; }); }
  // Reads the folder at most every three hours (or when asked) and drops wallpapers whose picture left the folder.
  function syncAlbum(force) {
    var source = albumSource();
    if (!source) { album.items = []; return; }
    if (album.busy || (!force && Date.now() - album.at < 3 * 3600000)) return;
    album.busy = true;
    source.list(function (error, items) {
      var keep = {}, gone;
      album.busy = false; album.at = Date.now();
      if (error) { album.error = String(error.message || error).slice(0, 120); return; }
      album.error = ''; album.items = items.slice(0, 200);
      album.items.forEach(function (item) { keep[item.key] = true; });
      gone = state.photos.filter(function (p) { return p.album && !keep[p.album]; });
      if (gone.length) {
        state.photos = state.photos.filter(function (p) { return gone.indexOf(p) < 0; });
        try { save(); } catch (e) { log('save failed: ' + e.message); }
        gone.forEach(function (p) { removeFiles(p.id); });
      }
    });
  }
  // Saves one prepared photo (seven JPEGs as base64). Returns { id } or { status, error }.
  function storePhoto(body, albumKey) {
    var files = body.files && typeof body.files === 'object' ? body.files : {}, kinds = Object.keys(FILES), buffers = {}, i, data, id, meta;
    if (state.photos.length >= MAX_PHOTOS) return { status: 409, error: 'The TV already has ' + MAX_PHOTOS + ' photos. Remove one first.' };
    for (i = 0; i < kinds.length; i++) {
      data = typeof files[kinds[i]] === 'string' ? Buffer.from(files[kinds[i]], 'base64') : null;
      if (!data || data.length < 200 || data.length > MAX_FILE || data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff) return { status: 400, error: 'The photo did not arrive complete. Try again.' };
      buffers[kinds[i]] = data;
    }
    id = 'u-' + crypto.randomBytes(8).toString('hex').slice(0, 10);
    try {
      kinds.forEach(function (kind) { fs.writeFileSync(path.join(dataDir, id + FILES[kind] + '.jpg'), buffers[kind]); });
      meta = cleanMeta(body.meta);
      state.photos.push({ id: id, name: cleanName(body.name), tone: meta.tone, ut: meta.ut, frostVeil: meta.frostVeil, album: albumKey });
      save();
    } catch (e) {
      removeFiles(id);
      state.photos = state.photos.filter(function (p) { return p.id !== id; });
      log('save failed: ' + e.message);
      return { status: 507, error: 'The TV could not save the photo. Its storage may be full.' };
    }
    return { id: id };
  }
  function tvPhotos() { return state.photos.map(function (p) { return { id: p.id, name: p.name, tone: p.tone, ut: p.ut, frostVeil: p.frostVeil, album: !!p.album }; }); }
  function removeFiles(id) {
    Object.keys(FILES).forEach(function (kind) { try { fs.unlinkSync(path.join(dataDir, id + FILES[kind] + '.jpg')); } catch (e) { /* already gone */ } });
  }

  function handle(req, res) {
    var remote = req.socket.remoteAddress, local = sameMachine(req.socket), url = String(req.url || '').split('?')[0], zone = /[?&]tz=(-?\d{1,4})\b/.exec(String(req.url || '')), origin = req.headers.origin, match;
    var host = String(req.headers.host || '').replace(/:\d+$/, '');
    if (!local && !privateAddress(remote)) { req.socket.destroy(); return; }
    // An address by number only: a hostile site cannot point its own name here.
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(host) && host !== 'localhost') return send(res, 400, { error: 'Open this page by the address shown on the TV.' });

    // --- TV app (loopback) ---
    if (url === '/api/tv' || url === '/api/tv/stop' || url === '/api/tv/photo' || url === '/api/tv/skip') {
      // Only the installed app (not a page from a website) or the test preview may ask.
      if (!local || (origin && /^https?:/i.test(origin) && origin !== allowedOrigin)) return send(res, 403, { error: 'Not available.' });
      var cors = origin ? { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' } : {};
      if (url === '/api/tv/stop') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Not available.' }, null, cors);
        send(res, 200, { ok: true }, null, cors);
        setTimeout(function () { stop(); if (options.exitOnStop) process.exit(0); }, 100);
        return;
      }
      if (url === '/api/tv/photo' || url === '/api/tv/skip') {
        // Sent as plain text so the TV app needs no cross-origin preflight.
        if (req.method !== 'POST') return send(res, 405, { error: 'Not available.' }, null, cors);
        return readBody(req, res, function (body) {
          var key = String(body.key || ''), stored;
          if (!album.items.some(function (item) { return item.key === key; }) || albumDone(key)) return send(res, 409, { error: 'Not wanted.' }, null, cors);
          if (url === '/api/tv/skip') { state.skipped[key] = 1; try { save(); } catch (e) { /* asked again later */ } return send(res, 200, { ok: true }, null, cors); }
          stored = storePhoto(body, key);
          send(res, stored.id ? 200 : stored.status, stored.id ? { ok: true, photos: tvPhotos() } : { error: stored.error }, null, cors);
        });
      }
      refreshAgenda(zone ? Number(zone[1]) : NaN); syncAlbum(false);
      var addresses = options.addresses || lanAddresses(), own = bare(req.socket.localAddress);
      if (!addresses.length && own && !loopback(req.socket.localAddress)) addresses = [own];
      return send(res, 200, { version: 1, port: server.address().port, code: state.code, addresses: addresses, max: MAX_PHOTOS, photos: tvPhotos(), events: currentEvents(), album: albumPending().slice(0, 1).map(function (item) { return { key: item.key, name: cleanName(item.name) }; }) }, null, cors);
    }
    match = /^\/album\/([0-9a-zA-Z]{1,40})$/.exec(url);
    if (match) {
      var wanted = album.items.filter(function (item) { return item.key === match[1]; })[0], source = albumSource();
      if (req.method !== 'GET' || !local || !wanted || !source) return send(res, 404, { error: 'Not found.' });
      // The TV app draws this picture to a canvas, which needs permission for its origin.
      return source.image(wanted, function (stream) {
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': origin || '*' });
        stream.pipe(res);
      }, function (error) { if (error && !res.headersSent) send(res, 502, { error: 'The picture could not be fetched.' }); });
    }
    match = /^\/p\/(u-[a-z0-9]{10})(|-thumb|-panel|-field-blur|-field-frost|-field-clear|-study-soft)\.jpg$/.exec(url);
    if (match) {
      if (req.method !== 'GET' || (!local && !signedIn(req))) return send(res, 403, { error: 'Not available.' });
      return fs.readFile(path.join(dataDir, match[1] + match[2] + '.jpg'), function (error, data) {
        if (error) return send(res, 404, { error: 'Not found.' });
        send(res, 200, data, 'image/jpeg', { 'Cache-Control': 'private, max-age=31536000, immutable' });
      });
    }

    // --- phone ---
    if (url === '/prepare.js' && req.method === 'GET') return send(res, 200, fs.readFileSync(path.join(__dirname, '..', 'assets', 'prepare.js')), 'text/javascript; charset=utf-8');
    if (url === '/' && req.method === 'GET') {
      if (!page) page = fs.readFileSync(path.join(__dirname, 'phone.html'));
      return send(res, 200, page, 'text/html; charset=utf-8', { 'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'", 'Referrer-Policy': 'no-referrer' });
    }
    if (url.indexOf('/api/') !== 0) return send(res, 404, { error: 'Not found.' });
    // Changes need a header that another site cannot add without permission.
    if (req.method !== 'GET' && req.headers['x-cleanframe'] !== '1') return send(res, 403, { error: 'Not available.' });
    if (url === '/api/login' && req.method === 'POST') {
      return readBody(req, res, function (body) {
        if (Date.now() < lockedUntil) return send(res, 429, { error: 'Too many wrong codes. Try again in a few minutes.' });
        if (String(body.code || '').replace(/\D/g, '') !== state.code) {
          if (++failures >= LOCK_AFTER) { failures = 0; lockedUntil = Date.now() + LOCK_MS; }
          return send(res, 401, { error: 'That code does not match the one on the TV.' });
        }
        failures = 0;
        var token = crypto.randomBytes(32).toString('hex');
        state.sessions.push(sha(token)); state.sessions = state.sessions.slice(-20); save();
        send(res, 200, { ok: true }, null, { 'Set-Cookie': COOKIE + '=' + token + '; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict' });
      });
    }
    if (!signedIn(req)) return send(res, 401, { error: 'Enter the code shown on the TV.' });
    if (url === '/api/photos' && req.method === 'GET') return send(res, 200, { max: MAX_PHOTOS, photos: tvPhotos() });
    if (url === '/api/photos' && req.method === 'POST') {
      return readBody(req, res, function (body) {
        var stored = storePhoto(body), id = stored.id;
        if (!id) return send(res, stored.status, { error: stored.error });
        send(res, 200, { ok: true, id: id, photos: tvPhotos() });
      });
    }
    if (url === '/api/dropbox' && req.method === 'GET') return send(res, 200, { linked: !!state.dropbox, error: album.error, found: album.items.length, waiting: albumPending().length, added: state.photos.filter(function (p) { return p.album; }).length });
    if (url === '/api/dropbox/start' && req.method === 'POST') {
      return readBody(req, res, function (body) {
        var key = String(body.key || '').trim();
        if (!/^[a-z0-9]{8,40}$/.test(key)) return send(res, 400, { error: 'That does not look like a Dropbox app key.' });
        album.linking = dropbox.begin(key); album.linking.key = key;
        send(res, 200, { ok: true, url: album.linking.url });
      });
    }
    if (url === '/api/dropbox/finish' && req.method === 'POST') {
      return readBody(req, res, function (body) {
        var linking = album.linking;
        if (!linking) return send(res, 400, { error: 'Start again with the app key.' });
        (options.dropbox || dropbox).finish(linking.key, linking.verifier, String(body.code || '').trim(), function (error, refresh) {
          if (error) return send(res, 400, { error: String(error.message || 'Dropbox did not accept that code.') });
          state.dropbox = { key: linking.key, refresh: refresh }; album.linking = null; album.source = null; album.at = 0;
          try { save(); } catch (e) { return send(res, 507, { error: 'The TV could not save that.' }); }
          syncAlbum(true);
          send(res, 200, { ok: true });
        });
      });
    }
    if (url === '/api/dropbox/unlink' && req.method === 'POST') {
      state.dropbox = null; album.source = null; album.items = []; album.error = '';
      try { save(); } catch (e) { log('save failed: ' + e.message); }
      return send(res, 200, { ok: true });
    }
    if (url === '/api/dropbox/check' && req.method === 'POST') { syncAlbum(true); return send(res, 200, { ok: true }); }
    if (url === '/api/calendar' && req.method === 'GET') return send(res, 200, { count: state.calendars.length, failed: agenda.failed, checked: agenda.at, events: currentEvents() });
    if (url === '/api/calendar' && req.method === 'POST') {
      return readBody(req, res, function (body) {
        var given = Array.isArray(body.addresses) ? body.addresses.filter(function (a) { return String(a || '').trim(); }) : [], good = given.map(calendar.allowed).filter(Boolean);
        if (good.length !== given.length || good.length > 4) return send(res, 400, { error: 'Use up to four secret iCal addresses from Google, iCloud or Outlook (they start with https and end in .ics).' });
        state.calendars = good; agenda.events = [];
        try { save(); } catch (e) { return send(res, 507, { error: 'The TV could not save that.' }); }
        refreshAgenda(NaN, true);
        send(res, 200, { ok: true, count: good.length });
      });
    }
    match = /^\/api\/photos\/(u-[a-z0-9]{10})$/.exec(url);
    if (match && req.method === 'DELETE') {
      state.photos = state.photos.filter(function (p) { return p.id !== match[1]; });
      try { save(); } catch (e) { log('save failed: ' + e.message); }
      removeFiles(match[1]);
      return send(res, 200, { ok: true, photos: tvPhotos() });
    }
    send(res, 404, { error: 'Not found.' });
  }

  function start(done) {
    if (server) return done && done(null, server.address().port);
    dataDir = chooseDataDir();
    if (!dataDir) return done && done(new Error('No folder to keep photos in'));
    try { load(); } catch (e) { return done && done(e); }
    var s = http.createServer(function (req, res) {
      try { handle(req, res); } catch (e) { log('request failed: ' + (e && e.stack || e)); try { send(res, 500, { error: 'Something went wrong on the TV.' }); } catch (ignore) { /* closed */ } }
    });
    s.timeout = 120000;
    s.on('connection', function (socket) { sockets.push(socket); socket.on('close', function () { var i = sockets.indexOf(socket); if (i >= 0) sockets.splice(i, 1); }); });
    s.on('error', function (e) { log('server: ' + e.message); if (!server && done) { var cb = done; done = null; cb(e); } });
    s.listen(port, options.host || '0.0.0.0', function () { server = s; log('listening on ' + s.address().port + ', data in ' + dataDir); if (done) { var cb = done; done = null; cb(null, s.address().port); } });
  }
  function stop() {
    var s = server; server = null;
    if (s) try { s.close(); } catch (e) { /* closed */ }
    sockets.slice().forEach(function (socket) { try { socket.destroy(); } catch (e) { /* closed */ } });
  }
  return { start: start, stop: stop };
}

// --- TV service entry points ---
var running = null, starting = false;
function packageFromManifest() {
  try { return /<tizen:application\b[^>]*\bpackage\s*=\s*["']([A-Za-z0-9]{10})["']/.exec(fs.readFileSync(path.join(__dirname, '..', 'config.xml'), 'utf8'))[1]; } catch (e) { return undefined; }
}
function startOnTv() {
  if (running || starting) return;
  starting = true;
  try {
    var service = create({ packageId: packageFromManifest(), exitOnStop: true });
    service.start(function (error) { starting = false; if (error) log('start failed: ' + error.message); else running = service; });
  } catch (e) { starting = false; log('fatal: ' + (e && e.stack || e)); }
}
function stopOnTv() { var s = running; running = null; if (s) s.stop(); }
module.exports.onStart = startOnTv;
module.exports.onRequest = startOnTv;
module.exports.onStop = stopOnTv;
module.exports.onExit = stopOnTv;
module.exports.create = create;
