// Calendar feed reader for the home screen: fetches private iCal addresses and
// returns the next few events. Old-Node syntax only (see index.js).
'use strict';
var https = require('https');
var urlmod = require('url');

var HOSTS = /(^|\.)(calendar\.google\.com|icloud\.com|outlook\.office365\.com|outlook\.live\.com|office\.com)$/i;
var MAX_BYTES = 3 * 1024 * 1024;
var DAY = 86400000;

function allowed(address) {
  var u;
  try { u = urlmod.parse(String(address || '').trim().replace(/^webcal:/i, 'https:')); } catch (e) { return null; }
  if (!u || u.protocol !== 'https:' || !u.hostname || !HOSTS.test(u.hostname) || u.auth || String(address).length > 600) return null;
  return u.href;
}
function fetchText(address, hops, done) {
  var finished = false, req;
  function finish(error, text) { if (finished) return; finished = true; done(error, text); }
  try {
    req = https.get(address, function (res) {
      var chunks = [], size = 0, next;
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops > 0) {
        next = allowed(urlmod.resolve(address, res.headers.location)); res.resume();
        if (!next) return finish(new Error('redirect refused'));
        return fetchText(next, hops - 1, finish);
      }
      if (res.statusCode !== 200) { res.resume(); return finish(new Error('status ' + res.statusCode)); }
      res.on('data', function (chunk) { size += chunk.length; if (size > MAX_BYTES) { req.abort(); finish(new Error('too large')); } else chunks.push(chunk); });
      res.on('end', function () { finish(null, Buffer.concat(chunks).toString('utf8')); });
    });
    req.setTimeout(15000, function () { req.abort(); finish(new Error('timed out')); });
    req.on('error', function (e) { finish(e); });
  } catch (e) { finish(e); }
}

// "20261227T150000Z" / "20261227T150000" (calendar-local) / "20261227" (all day).
// Local times are read in the home's zone: offset is minutes east of UTC, sent by the TV app.
function parseTime(value, offset) {
  var m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?$/.exec(String(value || '').trim()), ms;
  if (!m) return null;
  if (!m[4]) return { allDay: true, ms: Date.UTC(+m[1], +m[2] - 1, +m[3]) - offset * 60000 };
  ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  return { allDay: false, ms: m[7] ? ms : ms - offset * 60000 };
}
function unescapeText(value) { return String(value || '').replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60); }
function parseRule(text) { var rule = {}; String(text || '').split(';').forEach(function (part) { var i = part.indexOf('='); if (i > 0) rule[part.slice(0, i).toUpperCase()] = part.slice(i + 1); }); return rule; }

// The first start at or after `from`. Covers the common repeats (daily, weekly with
// days, monthly and yearly by date); anything else shows only its first date.
function nextStart(ev, from, offset) {
  var rule = ev.rule, start = ev.start.ms, length = ev.end - start, interval, until, count, days, n, t, k, d, local, limit = from + 370 * DAY, codes = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  function ok(time) { return ev.skip.indexOf(time) < 0; }
  if (start + length > from && ok(start)) return start;
  if (!rule || !rule.FREQ) return null;
  interval = Math.max(1, parseInt(rule.INTERVAL, 10) || 1);
  until = rule.UNTIL ? (parseTime(rule.UNTIL, offset) || { ms: Infinity }).ms + (rule.UNTIL.length === 8 ? DAY : 0) : Infinity;
  count = rule.COUNT ? parseInt(rule.COUNT, 10) : Infinity;
  days = rule.BYDAY ? rule.BYDAY.split(',').map(function (code) { return codes.indexOf(code.replace(/^[+-]?\d+/, '')); }).filter(function (i) { return i >= 0; }) : null;
  if (rule.BYDAY && /\d/.test(rule.BYDAY)) return null;
  local = new Date(start + offset * 60000); n = 0;
  if (rule.FREQ === 'DAILY' || (rule.FREQ === 'WEEKLY' && !days)) {
    k = interval * (rule.FREQ === 'DAILY' ? 1 : 7) * DAY;
    n = Math.max(0, Math.ceil((from - length - start) / k));
    for (; n < count; n++) { t = start + n * k; if (t > until || t > limit) return null; if (t + length > from && ok(t)) return t; }
    return null;
  }
  if (rule.FREQ === 'WEEKLY') {
    // Walk day by day from the first week; count every matching day.
    for (d = 0, n = 0; n < count && d < 370 * 6; d++) {
      t = start + d * DAY;
      if (t > until || t > limit) return null;
      if (Math.floor((d + local.getUTCDay()) / 7) % interval !== 0) continue;
      if (days.indexOf((local.getUTCDay() + d) % 7) < 0) continue;
      n++;
      if (t + length > from && ok(t)) return t;
    }
    return null;
  }
  if (rule.FREQ === 'MONTHLY' || rule.FREQ === 'YEARLY') {
    if (rule.BYDAY || rule.BYSETPOS) return null;
    for (n = 0; n < count && n < 1200; n++) {
      k = n * interval * (rule.FREQ === 'YEARLY' ? 12 : 1);
      d = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + k, local.getUTCDate(), local.getUTCHours(), local.getUTCMinutes()));
      if (d.getUTCDate() !== local.getUTCDate()) continue;
      t = d.getTime() - offset * 60000;
      if (t > until || t > limit) return null;
      if (t + length > from && ok(t)) return t;
    }
  }
  return null;
}
function parse(text, from, offset) {
  var lines = String(text).replace(/\r?\n[ \t]/g, '').split(/\r?\n/), out = [], ev = null, i, m, name, value, t, changed = {};
  for (i = 0; i < lines.length; i++) {
    if (lines[i] === 'BEGIN:VEVENT') { ev = { skip: [] }; continue; }
    if (!ev) continue;
    if (lines[i] === 'END:VEVENT') {
      if (ev.start && ev.status !== 'CANCELLED') {
        if (!ev.end || ev.end <= ev.start.ms) ev.end = ev.start.ms + (ev.start.allDay ? DAY : 3600000);
        out.push(ev);
        if (ev.moved !== undefined) changed[ev.uid + '|' + ev.moved] = true;
      }
      ev = null; continue;
    }
    m = /^([A-Z-]+)((?:;[^:]*)?):(.*)$/.exec(lines[i]);
    if (!m) continue;
    name = m[1]; value = m[3];
    if (name === 'SUMMARY') ev.title = unescapeText(value);
    else if (name === 'UID') ev.uid = value;
    else if (name === 'STATUS') ev.status = value.toUpperCase();
    else if (name === 'DTSTART') ev.start = parseTime(value, offset);
    else if (name === 'DTEND') { t = parseTime(value, offset); if (t) ev.end = t.ms; }
    else if (name === 'RRULE') ev.rule = parseRule(value);
    else if (name === 'RECURRENCE-ID') { t = parseTime(value, offset); if (t) ev.moved = t.ms; }
    else if (name === 'EXDATE') value.split(',').forEach(function (one) { var x = parseTime(one, offset); if (x) ev.skip.push(x.ms); });
  }
  return out.map(function (one) {
    // A moved or edited occurrence replaces the one its series would produce.
    if (one.rule) Object.keys(changed).forEach(function (key) { if (key.indexOf(one.uid + '|') === 0) one.skip.push(Number(key.slice(one.uid.length + 1))); });
    var when = nextStart(one, from, offset);
    return when === null ? null : { title: one.title || 'Busy', start: when, allDay: one.start.allDay };
  }).filter(Boolean);
}
function upcoming(addresses, from, offset, done) {
  var left = addresses.length, events = [], failed = 0;
  if (!left) return done([], 0);
  addresses.forEach(function (address) {
    fetchText(address, 3, function (error, text) {
      if (error) failed++;
      else try { events = events.concat(parse(text, from, offset)); } catch (e) { failed++; }
      if (--left) return;
      events.sort(function (a, b) { return a.start - b.start || (a.title < b.title ? -1 : 1); });
      done(events.filter(function (e, i) { return !i || e.start !== events[i - 1].start || e.title !== events[i - 1].title; }).slice(0, 5), failed);
    });
  });
}
module.exports = { allowed: allowed, parse: parse, upcoming: upcoming };
