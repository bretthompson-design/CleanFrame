/* Public Tizen application APIs. No Mac server, network address or credentials. */
(function () {
  'use strict';
  var IDS = {
    youtube: '9Ur5IzDKqV.TizenYouTube', paramountplus: 'rJyOSqC6Up.CBSAllAccess',
    disneyplus: 'MCmYXNxgcu.DisneyPlus', primevideo: 'org.tizen.primevideo',
    spotify: 'rJeHak5zRg.Spotify', hbomax: '5b8c3eb16b.BeamCTVDev', peacock: 'gzcc4LRFBF.Peacock', netflix: 'org.tizen.netflix-app',
    appletv: 'com.samsung.tv.aria-video', applemusic: 'org.tizen.apple.apple-music',
    stremio: 'IkWsFHtOY9.Stremio', abciview: 'mWK87Xghap.ABCiview', sbs: 'OyE7OuxlUi.SBSOnDemand'
  };
  var STREAMING = ['as6cYRgkPy.Binge', '73iTZRTc34.Stan',
    'cj37Ni3qXM.HBONow', 'LBUAQX1exg.Hulu',
    'Rk72oKFsRS.OtterKidsProd', '70fRFUwYlD.OtterGAProd', 'PvWgqxV3Xa.YouTubeTV',
    'XtU8fQk2gN.ESPN', 'ZmmGjO6VKO.slingtv', 'VtuWAiZdHN.STARZPlay', 'ckfgqqzvt0.dplus',
    'kk8MbItQ0H.VUDU', 'Jz7aUrV2Q4.Twitch', 'OK2Rdkjmsi.IMDbTV', 'Ob3XhAVMu6.amcplus',
    'KaLitts8bq.tenplaySamsungTizen', 'eYuOiOLYQX.KayoSports', 'Ne2ZsPWdKl.9NOW',
    '3KA0pm7a7V.TubiTV', 'icp4AvUPiA.7plus'];
  var CONSUMER_SYSTEM = ['org.tizen.browser', 'com.microsoft.copilot'];
  var EXTRA_BRANDS = {'cj37Ni3qXM.HBONow': 'hbomax', '3KA0pm7a7V.TubiTV': 'tubi'};
  var INTERNAL = ['adplatform.ADPlayer', 'WykOS4t4F0.cmsWebApp', '25emanual3.emanual',
    'd0m1lV1nt2.emanual', '2022ePop01.SmartTV',
    'ZODRT12q2l.WebAccountExtension', 'ByJlgt0XeD.CastSettingsApp', 'tv6pbVMQFF.PrivacyChoices'];
  var SELF = 'nClrkHome1.FrameHome';
  function api() { return window.tizen && window.tizen.application; }
  function selfId() {
    try { return api().getCurrentApplication().appInfo.id || SELF; }
    catch (err) { return SELF; }
  }
  function unavailable(done) {
    done({ message: 'Open CleanFrame on the TV to use this control.', detail: 'The web preview cannot control the TV.' });
  }
  function failure(err) {
    return { message: 'The TV could not open this screen.', detail: err && (err.message || err.name) || 'Try again, or press the remote’s Home button to return to CleanFrame.' };
  }
  function bounded(done, timeout) {
    var finished = false, timer = setTimeout(function () { finish({ message: 'The TV did not respond. Please try again.' }); }, timeout || 8000);
    function finish(err, value) { if (finished) return; finished = true; clearTimeout(timer); done(err, value); }
    return finish;
  }
  var sourceCancel = null, reported = '';
  function cancelSource() { if (sourceCancel) sourceCancel(); }
  function sources(done) {
    var sys = window.tizen && window.tizen.systeminfo, tvw = window.tizen && window.tizen.tvwindow;
    if (!sys || typeof sys.getPropertyValue !== 'function' || !tvw || typeof tvw.setSource !== 'function') { unavailable(done); return; }
    var finish = bounded(done);
    try {
      sys.getPropertyValue('VIDEOSOURCE', function (video) {
        var list = [], byPort = {}, active = null;
        try { if (typeof tvw.getSource === 'function') active = tvw.getSource(); } catch (err) { /* Status may be unavailable while discovery still works. */ }
        function record(src, connected) {
          if (!src || src.type !== 'HDMI' || typeof src.number !== 'number' || !isFinite(src.number) || src.number < 0 || Math.floor(src.number) !== src.number) return;
          var key = String(src.number), item = byPort[key];
          if (!item) {
            item = { number: src.number, name: 'HDMI ' + src.number, connected: false, active: !!(active && active.type === 'HDMI' && active.number === src.number), source: src };
            byPort[key] = item; list.push(item);
          }
          if (connected) { item.connected = true; item.source = src; }
        }
        if (video && Array.isArray(video.disconnected)) video.disconnected.forEach(function (src) { record(src, false); });
        if (video && Array.isArray(video.connected)) video.connected.forEach(function (src) { record(src, true); });
        // Owner-listed ports the TV left out are still offered. tvwindow.setSource only takes the TV's own
        // source objects, so an extra port borrows the prototype of any source the TV did report.
        var seen = [], proto = null;
        ['connected', 'disconnected'].forEach(function (group) {
          if (video && Array.isArray(video[group])) video[group].forEach(function (src) {
            if (!src) return;
            seen.push(String(src.type) + ' ' + String(src.number) + (group === 'connected' ? '' : ' (off)'));
            if (!proto) proto = Object.getPrototypeOf(src);
          });
        });
        reported = seen.length ? seen.join(', ') : 'none';
        (window.CleanFrameExtraInputs || []).forEach(function (n) {
          if (byPort[String(n)]) return;
          var src = { type: 'HDMI', number: n };
          try {
            if (proto && proto !== Object.prototype) {
              src = Object.create(proto);
              Object.defineProperty(src, 'type', { value: 'HDMI', enumerable: true });
              Object.defineProperty(src, 'number', { value: n, enumerable: true });
            }
          } catch (err) { src = { type: 'HDMI', number: n }; }
          record(src, false);
        });
        list.sort(function (a, b) { return a.number - b.number; });
        finish(null, list);
      }, function (err) { finish(failure(err)); });
    } catch (err) { finish(failure(err)); }
  }
  function setSource(port, done) {
    cancelSource();
    var tvw = window.tizen && window.tizen.tvwindow, app = api(), finished = false;
    if (typeof port !== 'number' || !isFinite(port) || port < 0 || Math.floor(port) !== port) { done({ message: 'This HDMI input is not available.' }); return; }
    if (!tvw || typeof tvw.setSource !== 'function' || !app || typeof app.launch !== 'function') { unavailable(done); return; }
    var timer = setTimeout(function () { finish({ message: 'The TV did not respond. Please try again.' }); }, 8000);
    function finish(err, value) {
      if (finished) return;
      finished = true; clearTimeout(timer);
      if (sourceCancel === cancel) sourceCancel = null;
      done(err, value);
    }
    function cancel() { finish({ message: 'Input change cancelled.', cancelled: true }); }
    sourceCancel = cancel;
    sources(function (err, list) {
      if (finished) return;
      if (err) { finish(err); return; }
      var input = null;
      list.some(function (item) { if (item.number === port) { input = item; return true; } return false; });
      if (!input) { finish({ message: 'This HDMI input is no longer available.' }); return; }
      try {
        tvw.setSource(input.source, function (selected) {
          if (finished) return;
          if (selected && (selected.type !== 'HDMI' || selected.number !== port)) { finish({ message: 'The TV selected a different input. Please try again.' }); return; }
          try {
            app.launch('org.tizen.tv-viewer', function () { finish(null, input); }, function () {
              finish({ message: 'The input was selected, but the TV viewer could not open.', detail: 'Use the remote’s Source control to view the input.' });
            });
          } catch (error) { finish({ message: 'The input was selected, but the TV viewer could not open.' }); }
        }, function (error) { if (!finished) finish(explain(error)); });
      } catch (error) { finish(explain(error)); }
    });
    // A refused switch says which sources the TV itself listed, so a missing port can be diagnosed from a photo.
    function explain(error) {
      var fault = failure(error);
      fault.detail = (fault.detail ? fault.detail + ' ' : '') + 'TV sources: ' + reported + '.';
      return fault;
    }
  }
  function launchApp(id, done) {
    if (!api()) { unavailable(done); return; }
    var finish = bounded(done);
    try { api().launch(id, function () { finish(null); }, function (err) { finish(failure(err)); }); }
    catch (err) { finish(failure(err)); }
  }
  function launch(brand, done) {
    if (!IDS[brand]) { done({message: 'This app has no launch target.'}); return; }
    launchApp(IDS[brand], done);
  }
  function art(done) {
    if (!api()) { unavailable(done); return; }
    var finish = bounded(done);
    try {
      var data = [new tizen.ApplicationControlData('mode', ['fullscreen']), new tizen.ApplicationControlData('requester', ['mobile'])];
      var control = new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/default', null, null, null, data);
      api().launchAppControl(control, 'org.tizen.art-app', function () { finish(null); }, function (err) { finish(failure(err)); });
    } catch (err) { finish(failure(err)); }
  }
  function openUrl(url, done) {
    if (!api()) { unavailable(done); return; }
    var finish = bounded(done);
    try {
      var control = new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/view', url, null, null, null);
      api().launchAppControl(control, 'org.tizen.browser', function () { finish(null); }, function (err) { finish(failure(err)); });
    } catch (err) { finish(failure(err)); }
  }
  function home(done) { launchApp('com.samsung.tv.csfs', done); }
  /* A 2020 Frame on Tizen 5.5 starts com.samsung.tv.coba.setting without showing it;
     org.tizen.menu opened its visible TV settings. Unknown versions keep the original target. */
  function platformMajor() {
    try { return parseInt(window.tizen.systeminfo.getCapability('http://tizen.org/feature/platform.version'), 10) || 0; }
    catch (err) { return 0; }
  }
  function settingsTarget() {
    var major = platformMajor();
    return major > 0 && major < 6 ? 'org.tizen.menu' : 'com.samsung.tv.coba.setting';
  }
  function settings(done) { launchApp(settingsTarget(), done); }
  function apps(done) {
    if (!api()) { unavailable(done); return; }
    // Large installed catalogues can take longer than a launch response.
    var finish = bounded(done, 20000);
    try {
      api().getAppsInfo(function (list) {
        var known = {}, seen = {}, result = [], self = selfId();
        Object.keys(IDS).forEach(function (brand) { known[IDS[brand]] = brand; });
        list.forEach(function (a) {
          var primary = !!known[a.id], stream = STREAMING.indexOf(a.id) >= 0;
          var consumer = /^[A-Za-z0-9]{10}\.[A-Za-z0-9_-]+$/.test(a.id) || CONSUMER_SYSTEM.indexOf(a.id) >= 0;
          if (a.id === self || INTERNAL.indexOf(a.id) >= 0 || seen[a.id] || !a.name || (!primary && !stream && (!a.show || !consumer))) return;
          if (!primary && /(?:service|worker|preview|promotion|plugin|launcher|test|sdk|^ep[ -]|factory|daemon)/i.test(a.name + ' ' + a.id)) return;
          if (/-dummy$/.test(a.id) || a.id === 'com.samsung.tv.cobalt-yt') return;
          seen[a.id] = true;
          result.push({ appId: a.id, name: a.name, brand: known[a.id] || EXTRA_BRANDS[a.id] || '', icon: a.iconPath || '', rank: primary ? Object.keys(IDS).indexOf(known[a.id]) : (stream ? 20 : 30) });
        });
        result.sort(function (a, b) { return a.rank - b.rank || a.name.toLowerCase().localeCompare(b.name.toLowerCase()); });
        finish(null, result);
      }, function (err) { finish(failure(err)); });
    } catch (err) { finish(failure(err)); }
  }
  /* Starts a service of this package (the phone photo page). Failure is quiet: Home works without it. */
  function startService(name) {
    var id = selfId().split('.')[0] + '.' + name;
    function plain() { try { api().launch(id, function () {}, function () {}); } catch (err) { /* unavailable */ } }
    if (!api()) return;
    try { api().launchAppControl(new window.tizen.ApplicationControl('http://tizen.org/appcontrol/operation/service'), id, function () {}, plain); }
    catch (err) { plain(); }
  }
  /* The TV's own network addresses, for firmware that blocks an app's loopback requests. */
  function addresses(done) {
    var found = [], left = 0, info = window.tizen && window.tizen.systeminfo;
    function add(value) { if (/^(\d{1,3}\.){3}\d{1,3}$/.test(value || '') && value !== '0.0.0.0' && found.indexOf(value) < 0) found.push(value); }
    function one() { if (--left === 0) done(found); }
    try { if (window.webapis && window.webapis.network) add(window.webapis.network.getIp()); } catch (err) { /* unavailable */ }
    if (!info) { done(found); return; }
    ['WIFI_NETWORK', 'ETHERNET_NETWORK'].forEach(function (name) {
      left++;
      try { info.getPropertyValue(name, function (value) { add(value && value.ipAddress); one(); }, one); }
      catch (err) { setTimeout(one, 0); }
    });
  }
  window.FrameDevice = { launch: launch, launchApp: launchApp, openUrl: openUrl, art: art, home: home, settings: settings, apps: apps, sources: sources, setSource: setSource, cancelSource: cancelSource, startService: startService, addresses: addresses };
}());
