// Dropbox folder as a photo source. The owner creates a Dropbox app with
// "App folder" access and files.metadata.read + files.content.read, then links
// it from the phone page with a one-time code (PKCE, so no app secret is kept).
// Old-Node syntax only (see index.js).
'use strict';
var https = require('https');
var crypto = require('crypto');

function b64url(buffer) { return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function form(fields) { return Object.keys(fields).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(fields[k]); }).join('&'); }
// One https request; calls done(error, status, body Buffer). With `pipe`, a 200 body is streamed to it instead.
function call(host, path, headers, body, done, pipe) {
  var finished = false, req;
  function finish(error, status, data) { if (finished) return; finished = true; done(error, status, data); }
  headers['Content-Length'] = body ? Buffer.byteLength(body) : 0;
  try {
    req = https.request({ method: 'POST', host: host, path: path, headers: headers }, function (res) {
      var chunks = [], size = 0;
      if (pipe && res.statusCode === 200) { pipe(res); res.on('end', function () { finish(null, 200, null); }); return; }
      res.on('data', function (chunk) { size += chunk.length; if (size < 4 * 1024 * 1024) chunks.push(chunk); });
      res.on('end', function () { finish(null, res.statusCode, Buffer.concat(chunks)); });
    });
    req.setTimeout(30000, function () { req.abort(); finish(new Error('timed out')); });
    req.on('error', function (e) { finish(e); });
    req.end(body || undefined);
  } catch (e) { finish(e); }
}
function json(buffer) { try { return JSON.parse(buffer.toString('utf8')); } catch (e) { return null; } }

// link: { key, refresh } saved by the service. Returns the source the service's album code uses.
function create(link) {
  var token = '', tokenUntil = 0;
  function withToken(done) {
    if (token && Date.now() < tokenUntil) return done(null, token);
    call('api.dropboxapi.com', '/oauth2/token', { 'Content-Type': 'application/x-www-form-urlencoded' },
      form({ grant_type: 'refresh_token', refresh_token: link.refresh, client_id: link.key }), function (error, status, body) {
        var data = body && json(body);
        if (error || status !== 200 || !data || !data.access_token) return done(error || new Error('Dropbox sign-in was refused (' + status + ')'));
        token = data.access_token; tokenUntil = Date.now() + Math.max(60, (data.expires_in || 3600) - 300) * 1000;
        done(null, token);
      });
  }
  function rpc(path, args, done) {
    withToken(function (error, t) {
      if (error) return done(error);
      call('api.dropboxapi.com', path, { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, JSON.stringify(args), function (e, status, body) {
        var data = body && json(body);
        if (e || status !== 200 || !data) return done(e || new Error('Dropbox answered ' + status));
        done(null, data);
      });
    });
  }
  return {
    // done(error, [{ key, name, path }]) for the pictures in the app folder (not subfolders).
    list: function (done) {
      var found = [];
      function page(error, data) {
        if (error) return done(error);
        (data.entries || []).forEach(function (entry) {
          if (entry['.tag'] === 'file' && /\.(jpe?g|png|webp|heic)$/i.test(entry.name) && entry.rev) found.push({ key: String(entry.rev).replace(/[^0-9a-zA-Z]/g, '').slice(0, 40), name: entry.name.replace(/\.[^.]*$/, ''), path: entry.id });
        });
        if (data.has_more && found.length < 400) return rpc('/2/files/list_folder/continue', { cursor: data.cursor }, page);
        done(null, found);
      }
      rpc('/2/files/list_folder', { path: '', recursive: false, limit: 500 }, page);
    },
    // Streams a screen-sized JPEG of one picture to `pipe`; Dropbox does the resizing.
    image: function (item, pipe, done) {
      withToken(function (error, t) {
        if (error) return done(error);
        call('content.dropboxapi.com', '/2/files/get_thumbnail_v2', { Authorization: 'Bearer ' + t,
          'Dropbox-API-Arg': JSON.stringify({ resource: { '.tag': 'path', path: item.path }, format: 'jpeg', size: 'w2048h1536', mode: 'fitone_bestfit' }) }, null,
          function (e, status) { done(e || (status === 200 ? null : new Error('Dropbox answered ' + status))); }, pipe);
      });
    }
  };
}
// Linking: the phone opens `url`, the owner approves, Dropbox shows a code, the phone sends it back.
function begin(key) {
  var verifier = b64url(crypto.randomBytes(48));
  return { verifier: verifier, url: 'https://www.dropbox.com/oauth2/authorize?' + form({ client_id: key, response_type: 'code', token_access_type: 'offline',
    code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' }) };
}
function finish(key, verifier, code, done) {
  call('api.dropboxapi.com', '/oauth2/token', { 'Content-Type': 'application/x-www-form-urlencoded' },
    form({ grant_type: 'authorization_code', code: code, client_id: key, code_verifier: verifier }), function (error, status, body) {
      var data = body && json(body);
      if (error || status !== 200 || !data || !data.refresh_token) return done(error || new Error('Dropbox did not accept that code.'));
      done(null, data.refresh_token);
    });
}
module.exports = { create: create, begin: begin, finish: finish };
