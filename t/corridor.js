/*
 MoonAlign 띠 공유 페이지(/t): spec 024 contracts/corridor-page.md. 손으로 쓰는 파일(생성물 아님).
 형식은 contracts/corridor-payload.md, 참조 구현은 scripts/share/make_corridor_fixtures.js, 견본은 Tests/Parity/fixtures/corridor_link.json.
 띠는 URL 해시(#)에만 있고 서버로 가지 않는다. 페이지는 다시 계산하지 않는다(실린 값 + 단순 기하뿐). 외부 요청은 지도 타일뿐이고
 '내 위치'도 이 기기 안에서만 쓴다. 앞부분(해석·기하)은 DOM과 분리돼 node 테스트(Tests/ShareLink/corridor-page.test.js)가 같은 함수를 부른다.
 base64url·해제는 /p/share.js(MoonShare)의 것을 쓴다(페이지가 먼저 싣는다).
*/
(function (root) {
  'use strict';

  var VERSION = 1;
  var MAX_LINK = 4000;
  var PAGE_PREFIX = 'https://moonalign.yjlab.io/t';
  var MAX_INFLATED = 32 * 1024;
  var STATIONS = ['iss', 'css'];
  var T_MIN = 1577836800, T_MAX = 4102444800;
  var KM_PER_DEG = 111.195;
  var STALE_MS = 24 * 3600 * 1000;
  var DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

  function isInt(v) { return typeof v === 'number' && Math.floor(v) === v && Math.abs(v) < 2147483648; }
  function isNum(v, lo, hi) { return typeof v === 'number' && isFinite(v) && v >= lo && v <= hi; }
  function cumsum(a) { var s = 0; return a.map(function (x) { s += x; return s; }); }
  function wrap180(d) { return ((d % 360) + 540) % 360 - 180; }

  /** 해시(또는 v.body) → {kind:'ok', corridor} | {kind:'unsupported', version} | {kind:'corrupt'}. inflateRaw(bytes, limit) → Uint8Array|null. */
  async function parseCorridorFragment(hash, inflateRaw, b64urlToBytes) {
    var frag = String(hash || '').replace(/^#/, '').trim();
    if (PAGE_PREFIX.length + 1 + frag.length > MAX_LINK) return { kind: 'corrupt' };
    var dot = frag.indexOf('.');
    if (dot < 0) return { kind: 'corrupt' };
    var vt = frag.slice(0, dot), body = frag.slice(dot + 1);
    if (!/^[0-9]{1,4}$/.test(vt)) return { kind: 'corrupt' };
    var v = parseInt(vt, 10);
    if (v < 1) return { kind: 'corrupt' };
    if (v > VERSION) return { kind: 'unsupported', version: v };
    if (!body) return { kind: 'corrupt' };
    var json;
    try {
      var bytes = await inflateRaw(b64urlToBytes(body), MAX_INFLATED);
      if (!bytes) return { kind: 'corrupt' };
      json = JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) { return { kind: 'corrupt' }; }
    return validate(json, v);
  }

  function validate(p, v) {
    var bad = { kind: 'corrupt' };
    if (!p || typeof p !== 'object' || Array.isArray(p)) return bad;
    if (typeof p.s !== 'string') return bad;
    if (STATIONS.indexOf(p.s) < 0) return { kind: 'unsupported', version: v };
    if (p.b !== 'moon' && p.b !== 'sun') return bad;
    if (typeof p.z !== 'string' || p.z.length < 1 || p.z.length > 64) return bad;
    if (!isInt(p.t0) || p.t0 < T_MIN || p.t0 > T_MAX) return bad;
    if (!Array.isArray(p.ts) || !Array.isArray(p.c) || !Array.isArray(p.e)) return bad;
    var n = p.ts.length;
    if (n < 2 || n > 2000 || p.c.length !== 2 * n || p.e.length !== 4 * n) return bad;
    if (![p.ts, p.c, p.e].every(function (a) { return a.every(isInt); })) return bad;
    if (p.ts.some(function (d) { return d < 0; })) return bad;
    var t = cumsum(p.ts);
    if (!isInt(p.nt) || p.nt < 0 || p.nt > t[n - 1]) return bad;
    if (!isNum(p.w, 0, 2000) || p.w === 0) return bad;
    if (!isNum(p.al, -5, 90) || !isNum(p.az, 0, 360)) return bad;
    if (p.ph != null && !isNum(p.ph, 0, 1)) return bad;
    if (p.il != null && !isNum(p.il, 0, 1)) return bad;
    if (p.ng != null && p.ng !== 1) return bad;
    if (p.src != null && (typeof p.src !== 'string' || p.src.length > 16)) return bad;
    if (!isInt(p.ca) || p.ca < T_MIN || p.ca > T_MAX) return bad;
    if (!isNum(p.u, 0, 4999.9)) return bad;
    var lon = cumsum(p.c.slice(0, n)), lat = cumsum(p.c.slice(n));
    function part(k) { return cumsum(p.e.slice(k * n, (k + 1) * n)); }
    var llo = part(0), lla = part(1), rlo = part(2), rla = part(3);
    var center = [], left = [], right = [];
    for (var i = 0; i < n; i++) {
      var pts = [[lon[i], lat[i]], [lon[i] + llo[i], lat[i] + lla[i]], [lon[i] + rlo[i], lat[i] + rla[i]]];
      if (pts.some(function (q) { return Math.abs(q[0]) > 5400000 || Math.abs(q[1]) > 900000; })) return bad;
      center.push([pts[0][0] / 1e4, pts[0][1] / 1e4, p.t0 * 1000 + t[i] * 100]);
      left.push([pts[1][0] / 1e4, pts[1][1] / 1e4]);
      right.push([pts[2][0] / 1e4, pts[2][1] / 1e4]);
    }
    return { kind: 'ok', corridor: {
      station: p.s, body: p.b, timeZoneId: p.z, nearestTimeMs: p.t0 * 1000 + p.nt * 100,
      center: center, left: left, right: right, widthKm: p.w, altDeg: p.al, azDeg: p.az,
      phase: p.ph == null ? null : p.ph, illuminationFraction: p.il == null ? null : p.il,
      night: p.ng === 1, source: p.src == null ? '' : p.src, computedAtMs: p.ca * 1000, uncertKm: p.u,
    } };
  }

  // ── 기하(국소 등거리, 수십 km 안 오차 < 0.5%). 점은 {lon, lat}, 띠 점은 [lon, lat(, t)].

  function xy(q, ref) {
    var k = Math.cos(ref.lat * Math.PI / 180) * KM_PER_DEG;
    return { x: wrap180(q[0] - ref.lon) * k, y: (q[1] - ref.lat) * KM_PER_DEG };
  }
  /** 원점(ref)에서 선분 a-b까지: {d, f(0~1), x, y}. */
  function segNear(a, b) {
    var dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
    var f = L2 > 0 ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / L2)) : 0;
    var x = a.x + dx * f, y = a.y + dy * f;
    return { d: Math.sqrt(x * x + y * y), f: f, x: x, y: y };
  }
  function fromXY(x, y, ref) {
    var k = Math.cos(ref.lat * Math.PI / 180) * KM_PER_DEG;
    return { lon: wrap180(ref.lon + x / k), lat: ref.lat + y / KM_PER_DEG };
  }

  /** 띠 안인가 — 연속 표본 4점(왼i, 왼i+1, 오른i+1, 오른i) 사각형 중 하나에 들면(앱 지도와 같은 그림). */
  function insideBand(pt, c) {
    for (var i = 0; i + 1 < c.center.length; i++) {
      var poly = [c.left[i], c.left[i + 1], c.right[i + 1], c.right[i]].map(function (q) { return xy(q, pt); });
      var inside = false;
      for (var a = 0, b = 3; a < 4; b = a++) {
        var pa = poly[a], pb = poly[b];
        if (((pa.y > 0) !== (pb.y > 0)) && (0 < (pb.x - pa.x) * (0 - pa.y) / (pb.y - pa.y) + pa.x)) inside = !inside;
      }
      if (inside) return true;
    }
    return false;
  }

  /** 중심선에 투영한 자리와 그 통과 시각. {lon, lat, t, km}. */
  function nearestCenter(pt, c) {
    var best = null;
    for (var i = 0; i + 1 < c.center.length; i++) {
      var s = segNear(xy(c.center[i], pt), xy(c.center[i + 1], pt));
      if (!best || s.d < best.d) best = { d: s.d, i: i, f: s.f, x: s.x, y: s.y };
    }
    var a = c.center[best.i], b = c.center[best.i + 1];
    var q = fromXY(best.x, best.y, pt);
    return { lon: q.lon, lat: q.lat, t: a[2] + (b[2] - a[2]) * best.f, km: best.d };
  }
  function timeAt(pt, c) { return nearestCenter(pt, c).t; }

  /** 띠 밖 점 → 가장 가까운 띠 가장자리(양옆 + 두 끝). {km, lon, lat, bearingDeg, t}. */
  function nearestEdge(pt, c) {
    var lines = [c.left, c.right], best = null, n = c.center.length;
    function consider(a, b) {
      var s = segNear(xy(a, pt), xy(b, pt));
      if (!best || s.d < best.d) best = s;
    }
    lines.forEach(function (L) { for (var i = 0; i + 1 < L.length; i++) consider(L[i], L[i + 1]); });
    consider(c.left[0], c.right[0]);
    consider(c.left[n - 1], c.right[n - 1]);
    var q = fromXY(best.x, best.y, pt);
    var bearing = (Math.atan2(best.x, best.y) * 180 / Math.PI + 360) % 360;
    return { km: best.d, lon: q.lon, lat: q.lat, bearingDeg: bearing, t: timeAt(q, c) };
  }
  function dir8(bearingDeg) { return DIRS[Math.round(((bearingDeg % 360) + 360) % 360 / 45) % 8]; }

  /** 누른 자리·내 위치 설명. {inside, t, km?, dir?, edge?}. */
  function describePoint(pt, c) {
    if (insideBand(pt, c)) return { inside: true, t: timeAt(pt, c) };
    var e = nearestEdge(pt, c);
    return { inside: false, t: e.t, km: e.km, dir: dir8(e.bearingDeg), edge: { lon: e.lon, lat: e.lat } };
  }

  function isPast(c, nowMs) { return c.center[c.center.length - 1][2] < nowMs; }
  function isStale(c, nowMs) { return nowMs - c.computedAtMs > STALE_MS; }
  function isNearHorizon(c) { return c.altDeg < 5; }
  /** 대표 지점 = 대표 순간에 가장 가까운 중심선 점. */
  function representative(c) {
    var best = c.center[0];
    c.center.forEach(function (q) { if (Math.abs(q[2] - c.nearestTimeMs) < Math.abs(best[2] - c.nearestTimeMs)) best = q; });
    return { lon: wrap180(best[0]), lat: best[1], t: best[2] };
  }
  /** Leaflet용 다각형들(연속 4점 사각형) — 경도는 펼친 값 그대로(날짜 변경선에서 끊기지 않게). */
  function quads(c) {
    var out = [];
    for (var i = 0; i + 1 < c.center.length; i++) {
      out.push([c.left[i], c.left[i + 1], c.right[i + 1], c.right[i]].map(function (q) { return [q[1], q[0]]; }));
    }
    return out;
  }
  function formatKm(km) { return km < 10 ? km.toFixed(1) + ' km' : Math.round(km) + ' km'; }
  function fill(tpl, vars) { return String(tpl || '').replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; }); }

  var api = {
    parseCorridorFragment: parseCorridorFragment, validate: validate, insideBand: insideBand, nearestCenter: nearestCenter,
    nearestEdge: nearestEdge, timeAt: timeAt, dir8: dir8, describePoint: describePoint, isPast: isPast, isStale: isStale,
    isNearHorizon: isNearHorizon, representative: representative, quads: quads, wrap180: wrap180, formatKm: formatKm, fill: fill,
    VERSION: VERSION,
  };
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }
  root.MoonCorridor = api;

  // ── 렌더(브라우저): 문구는 페이지가 싣는 CORRIDOR_STRINGS. 사용자 화면 문자열은 textContent로만.

  function lang() {
    var langs = (navigator.languages || [navigator.language || 'en']);
    for (var i = 0; i < langs.length; i++) {
      var l = String(langs[i]).toLowerCase().slice(0, 2);
      if (l === 'ko' || l === 'ja' || l === 'en') return l;
    }
    return 'en';
  }
  function platform() {
    var ua = navigator.userAgent || '';
    if (/android/i.test(ua)) return 'android';
    if (/iphone|ipad|ipod|macintosh/i.test(ua)) return 'apple';
    return 'other';
  }
  function el(id) { return document.getElementById(id); }
  function show(id, on) { var e = el(id); if (e) e.hidden = !on; }
  function setText(id, s) { var e = el(id); if (e) e.textContent = s; }
  function locale(L) { return L === 'ko' ? 'ko-KR' : L === 'ja' ? 'ja-JP' : 'en-US'; }
  function fmt(L, z, opts) {
    try { return new Intl.DateTimeFormat(locale(L), Object.assign({ timeZone: z, hourCycle: 'h23' }, opts)); }
    catch (e) { return new Intl.DateTimeFormat(locale(L), Object.assign({ timeZone: 'UTC', hourCycle: 'h23' }, opts)); }
  }
  function clock(L, z, ms) { return fmt(L, z, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(ms)); }
  function dayTime(L, z, ms) {
    return fmt(L, z, { month: 'short', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(ms));
  }
  // 시각마다 시간대 이름을 붙인다(EST·JST, 약자가 없는 곳은 GMT+2): 링크의 시간대는 보낸 사람의 계획 시간대라
  // 다른 나라에서 보면 자기 시각으로 읽기 쉽다. 그 순간의 이름이라 서머타임도 따라간다.
  function zoneName(L, z, ms) {
    try {
      var p = fmt(L, z, { hour: 'numeric', timeZoneName: 'short' }).formatToParts(new Date(ms));
      for (var i = 0; i < p.length; i++) if (p[i].type === 'timeZoneName') return p[i].value;
    } catch (e) { /* 이름을 못 구하면 붙이지 않는다 */ }
    return '';
  }
  function withZone(L, z, ms, s) { var n = zoneName(L, z, ms); return n ? s + ' ' + n : s; }
  function clockZ(L, z, ms) { return withZone(L, z, ms, clock(L, z, ms)); }
  function dayTimeZ(L, z, ms) { return withZone(L, z, ms, dayTime(L, z, ms)); }

  function appLink(fragment, plat) {
    var d = String(fragment || '').replace(/^#/, '');
    if (plat === 'android') return 'intent://t?d=' + d + '#Intent;scheme=moonalign;package=io.yjlab.moonalign;end';
    return 'moonalign://t?d=' + d;
  }
  function mapLinks(p, name) {
    var ll = p.lat.toFixed(5) + ',' + p.lon.toFixed(5);
    return {
      google: 'https://www.google.com/maps/search/?api=1&query=' + ll,
      apple: 'https://maps.apple.com/place?coordinate=' + ll + (name ? '&name=' + encodeURIComponent(name) : ''),
    };
  }

  var state = { c: null, S: {}, L: 'en', map: null, tapMarker: null, meMarker: null, me: null };

  function pointText(prefixKey, pt) {
    var S = state.S, c = state.c, d = describePoint(pt, c);
    var time = clockZ(state.L, c.timeZoneId, d.t);
    if (d.inside) return fill(S[prefixKey + '.inside'], { time: time });
    return fill(S[prefixKey + '.outside'], { dir: S['dir.' + d.dir] || d.dir, dist: formatKm(d.km), time: time });
  }

  function updateMapLinks() {
    var c = state.c, target = state.me ? nearestCenter(state.me, c) : representative(c);
    var links = mapLinks({ lon: wrap180(target.lon), lat: target.lat }, state.S['map.pin']);
    el('open-google').href = links.google;
    el('open-apple').href = links.apple;
  }

  function drawMap() {
    if (typeof L === 'undefined' || !el('map')) return;
    var leaflet = L, c = state.c;
    var map = leaflet.map('map', { zoomControl: true, attributionControl: true, scrollWheelZoom: false });
    state.map = map;
    leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    var color = c.station === 'css' ? '#FF2D55' : '#AF52DE';
    var opacity = isNearHorizon(c) ? 0.18 : 0.35;
    quads(c).forEach(function (q) {
      leaflet.polygon(q, { stroke: false, fillColor: color, fillOpacity: opacity, interactive: false }).addTo(map);
    });
    var line = c.center.map(function (q) { return [q[1], q[0]]; });
    leaflet.polyline(line, { color: color, weight: 2, opacity: isNearHorizon(c) ? 0.5 : 0.9, interactive: false }).addTo(map);
    var all = line.concat(c.left.map(function (q) { return [q[1], q[0]]; }), c.right.map(function (q) { return [q[1], q[0]]; }));
    map.fitBounds(leaflet.latLngBounds(all).pad(0.1));
    map.on('click', function (ev) {
      var pt = { lon: ev.latlng.lng, lat: ev.latlng.lat };
      if (state.tapMarker) state.tapMarker.remove();
      state.tapMarker = leaflet.circleMarker(ev.latlng, { radius: 6, color: '#fff', weight: 2, fillColor: '#17191d', fillOpacity: 1 }).addTo(map);
      setText('tap-info', pointText('tap', pt));
    });
  }

  function locate() {
    var S = state.S;
    if (!navigator.geolocation) { setText('me-info', S['locate.fail']); return; }
    navigator.geolocation.getCurrentPosition(function (pos) {
      var pt = { lon: pos.coords.longitude, lat: pos.coords.latitude };
      state.me = pt;   // 메모리에만(저장·전송 없음)
      if (state.map && typeof L !== 'undefined') {
        // 띠가 날짜 변경선 너머(펼친 경도)에 있으면 내 점도 같은 쪽에 그린다.
        var ref = state.c.center[0][0], lon = ref + wrap180(pt.lon - ref);
        if (state.meMarker) state.meMarker.remove();
        state.meMarker = L.circleMarker([pt.lat, lon], { radius: 7, color: '#fff', weight: 2, fillColor: '#2d5bd7', fillOpacity: 1 }).addTo(state.map);
      }
      setText('me-info', pointText('me', pt));
      updateMapLinks();
    }, function () { setText('me-info', S['locate.fail']); }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 });
  }

  async function render() {
    var Lg = lang();
    var S = (root.CORRIDOR_STRINGS || {})[Lg] || {};
    state.S = S; state.L = Lg;
    document.documentElement.lang = Lg;
    document.title = S['page.title'] || document.title;
    document.querySelectorAll('[data-s]').forEach(function (e) { if (S[e.dataset.s]) e.textContent = S[e.dataset.s]; });
    var plat = platform();
    var stores = el('stores');
    if (stores && plat === 'android') stores.insertBefore(el('store-play'), el('store-apple'));
    var share = root.MoonShare;
    if (!share || typeof DecompressionStream !== 'function') { show('state-browser', true); return; }
    var r = await parseCorridorFragment(location.hash, share.browserInflateRaw, share.b64urlToBytes);
    if (r.kind === 'unsupported') { show('state-unsupported', true); return; }
    if (r.kind !== 'ok') { show('state-corrupt', true); return; }
    var c = r.corridor, z = c.timeZoneId, now = Date.now();
    state.c = c;
    setText('c-title', S['title.' + c.station + '.' + c.body]);
    setText('c-time', dayTime(Lg, z, c.center[0][2]) + ' ~ ' + clockZ(Lg, z, c.center[c.center.length - 1][2]) + ' (' + z + ')');
    var bodyName = S['body.' + c.body];
    setText('c-peak', fill(S['peak.value'], {
      time: clockZ(Lg, z, c.nearestTimeMs), body: bodyName, alt: c.altDeg.toFixed(1), az: Math.round(c.azDeg),
    }));
    setText('c-width', formatKm(c.widthKm));
    setText('c-sky', c.body === 'moon' ? (c.night ? S['sky.night'] : S['sky.day']) : S['sky.sun']);
    if (c.illuminationFraction != null) { setText('c-phase', Math.round(c.illuminationFraction * 100) + '%'); show('row-phase-dt', true); show('row-phase-dd', true); }
    show('c-horizon', isNearHorizon(c));
    show('c-sun-safety', c.body === 'sun');
    show('c-past', isPast(c, now));
    setText('c-trust', fill(S['trust'], { time: dayTimeZ(Lg, z, c.computedAtMs), u: c.uncertKm.toFixed(1) }));
    if (isStale(c, now)) { el('c-trust').classList.add('stale'); show('c-stale', true); }
    el('open-app').href = appLink(location.hash, plat);
    if (plat === 'other') { el('open-app').hidden = true; document.querySelectorAll('[data-s="open.app.note"]').forEach(function (e) { e.hidden = true; }); }
    el('open-app').addEventListener('click', function () {
      var timer = setTimeout(function () {
        if (document.visibilityState !== 'visible') return;
        show('open-app-missing', true);
        var st = el('stores');
        if (st && st.scrollIntoView) st.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 1600);
      function cancel() { clearTimeout(timer); }
      document.addEventListener('visibilitychange', function () { if (document.visibilityState !== 'visible') cancel(); }, { once: true });
      window.addEventListener('pagehide', cancel, { once: true });
    });
    el('locate').addEventListener('click', locate);
    updateMapLinks();
    show('state-ok', true);
    drawMap();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render); else render();
    window.addEventListener('hashchange', function () { location.reload(); });
  }
})(typeof window !== 'undefined' ? window : this);
