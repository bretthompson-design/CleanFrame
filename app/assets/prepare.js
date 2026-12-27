/* Turns one picture into everything Home displays for a wallpaper: the 1920x1080 photo, thumbnail,
   panel backdrop and the four pre-blurred materials, plus how strongly Home should shade its text.
   Same recipe as scripts/build-materials.mjs, at quarter size in plain pixel maths so it needs no
   canvas filters. Used by the phone page, and by Home for album pictures while the TV is idle. */
(function () {
  'use strict';
  var W = 1920, H = 1080, Q = 4, QW = W / Q, QH = H / Q;
  function canvas(w, h) { var c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  function jpeg(c, quality) { return c.toDataURL('image/jpeg', quality).split(',')[1]; }
  function boxPass(src, dst, w, h, r, horizontal) {
    var lines = horizontal ? h : w, n = horizontal ? w : h, step = horizontal ? 4 : w * 4, line, i, k, base, sum = [0, 0, 0], a, b, d = 2 * r + 1;
    for (line = 0; line < lines; line++) {
      base = horizontal ? line * w * 4 : line * 4; sum[0] = sum[1] = sum[2] = 0;
      for (i = -r; i <= r; i++) { a = base + Math.max(0, Math.min(n - 1, i)) * step; for (k = 0; k < 3; k++) sum[k] += src[a + k]; }
      for (i = 0; i < n; i++) {
        a = base + i * step;
        for (k = 0; k < 3; k++) dst[a + k] = sum[k] / d;
        dst[a + 3] = 255;
        a = base + Math.max(0, i - r) * step; b = base + Math.min(n - 1, i + r + 1) * step;
        for (k = 0; k < 3; k++) sum[k] += src[b + k] - src[a + k];
      }
    }
  }
  function blur(data, w, h, sigma) {
    // Three box passes approximate a Gaussian of the given sigma.
    var r = Math.max(1, Math.round(Math.sqrt(sigma * sigma * 4 + 1) / 2 - .5)), a = new window.Float32Array(data), b = new window.Float32Array(data.length), i;
    for (i = 0; i < 3; i++) { boxPass(a, b, w, h, r, true); boxPass(b, a, w, h, r, false); }
    return a;
  }
  function saturate(d, s) {
    var i, r, g, b, l;
    for (i = 0; i < d.length; i += 4) {
      r = d[i]; g = d[i + 1]; b = d[i + 2]; l = .213 * r + .715 * g + .072 * b;
      d[i] = l + (r - l) * s; d[i + 1] = l + (g - l) * s; d[i + 2] = l + (b - l) * s;
    }
  }
  var linear = [], v;
  for (v = 0; v < 256; v++) linear.push(v / 255 <= .04045 ? v / 255 / 12.92 : Math.pow((v / 255 + .055) / 1.055, 2.4));
  function encode(x) { return 255 * (x <= .0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - .055); }
  function lin(x) { return linear[Math.max(0, Math.min(255, Math.round(x)))]; }
  function softClip(d) {
    var i, r, g, b, l, ratio;
    for (i = 0; i < d.length; i += 4) {
      r = lin(d[i]); g = lin(d[i + 1]); b = lin(d[i + 2]); l = .2126 * r + .7152 * g + .0722 * b;
      if (l > .82) { ratio = (.82 + .4 * (l - .82)) / l; d[i] = encode(r * ratio); d[i + 1] = encode(g * ratio); d[i + 2] = encode(b * ratio); }
    }
  }
  function full(floats, w, h) {
    var small = canvas(w, h), sc = small.getContext('2d'), px = sc.createImageData(w, h), out = canvas(W, H), oc = out.getContext('2d');
    px.data.set(floats); sc.putImageData(px, 0, 0);
    oc.imageSmoothingEnabled = true; oc.imageSmoothingQuality = 'high'; oc.drawImage(small, 0, 0, W, H);
    return out;
  }
  function luma(d, w, x0, y0, x1, y1) {
    var sum = 0, n = 0, x, y, i;
    for (y = y0; y < y1; y++) for (x = x0; x < x1; x++) { i = (y * w + x) * 4; sum += .2126 * d[i] + .7152 * d[i + 1] + .0722 * d[i + 2]; n++; }
    return sum / n;
  }
  function prepare(image, pos) {
    function cover(ctx, w, h) {
      var s = Math.max(w / image.width, h / image.height), dw = image.width * s, dh = image.height * s;
      ctx.drawImage(image, (w - dw) * pos.x, (h - dh) * pos.y, dw, dh);
    }
    var photo = canvas(W, H), pc = photo.getContext('2d'), files = {}, small, sd, c, d, frost, half, mean, count, x, y, i, k, lumas, high, tint, all, sx, grad, meta;
    pc.fillStyle = '#000'; pc.fillRect(0, 0, W, H); cover(pc, W, H);
    files.main = jpeg(photo, .9);
    c = canvas(512, 288); c.getContext('2d').drawImage(photo, 0, 0, 512, 288); files.thumb = jpeg(c, .82);
    small = canvas(QW, QH); sx = small.getContext('2d'); sx.drawImage(photo, 0, 0, QW, QH);
    sd = sx.getImageData(0, 0, QW, QH).data;

    d = blur(sd, QW, QH, 28 / Q); saturate(d, .92); softClip(d); files.blur = jpeg(full(d, QW, QH), .82);
    d = blur(sd, QW, QH, 42 / Q); saturate(d, .92); softClip(d); frost = full(d, QW, QH); files.frost = jpeg(frost, .82);
    c = canvas(320, 180); c.getContext('2d').drawImage(frost, 0, 0, 320, 180); files.panel = jpeg(c, .85);
    // Clear: a very light softening, from a half-size copy.
    half = canvas(W / 2, H / 2); half.getContext('2d').drawImage(photo, 0, 0, W / 2, H / 2);
    c = canvas(W, H); c.getContext('2d').drawImage(half, 0, 0, W, H); files.clear = jpeg(c, .86);

    // Soft: darker, low-detail dock material.
    c = canvas(QW, QH); x = c.getContext('2d'); x.drawImage(small, 0, 0);
    grad = x.createLinearGradient(0, 560 / Q, 0, QH);
    grad.addColorStop(0, 'rgba(4,10,12,0)'); grad.addColorStop(.7, 'rgba(4,10,12,.42)'); grad.addColorStop(1, 'rgba(4,10,12,.52)');
    x.fillStyle = grad; x.fillRect(0, 560 / Q, QW, 520 / Q);
    d = blur(x.getImageData(0, 0, QW, QH).data, QW, QH, 14 / Q); saturate(d, 1.12);
    mean = [0, 0, 0]; count = 0;
    for (y = 169; y < 227; y++) for (x = 24; x < 456; x++) { i = (y * QW + x) * 4; for (k = 0; k < 3; k++) mean[k] += d[i + k]; count++; }
    for (k = 0; k < 3; k++) mean[k] /= count;
    for (i = 0; i < d.length; i += 4) for (k = 0; k < 3; k++) d[i + k] = Math.max(0, Math.min(255, d[i + k])) * .65 + mean[k] * .35;
    lumas = [];
    for (y = 180; y < 227; y++) for (x = 28; x < 452; x++) { i = (y * QW + x) * 4; lumas.push(.2126 * d[i] + .7152 * d[i + 1] + .0722 * d[i + 2]); }
    lumas.sort(function (a, b) { return a - b; });
    high = lumas[Math.floor(lumas.length * .95)];
    tint = Math.max(.28, Math.min(.6, (high - 94) / (high - 8.87)));
    if (!(tint >= .28)) tint = .28;
    c = full(d, QW, QH); x = c.getContext('2d'); x.fillStyle = 'rgba(4,10,12,' + tint + ')'; x.fillRect(0, 0, W, H);
    files.soft = jpeg(c, .9);

    // How strongly the TV shades its text areas over this photo.
    all = luma(sd, QW, 0, 0, QW, QH);
    meta = { tone: all >= 110 ? 'light' : 'dark',
      ut: { tr: luma(sd, QW, 325, 0, QW, 55) >= 100 ? 'mist' : 'light', br: luma(sd, QW, 325, 215, QW, QH) >= 90 ? 'mist' : 'light' },
      frostVeil: all < 90 ? .12 : all < 125 ? .2 : all < 150 ? .3 : .44 };
    return { files: files, meta: meta };
  }

  window.CleanFramePrepare = prepare;
}());
