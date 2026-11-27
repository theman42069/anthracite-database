/* Anthracite Colliery Database: one page, six views, chosen by the address hash.
   Data: data/places.geojson and data/records.json, written by db/export_geojson.py. */
(function () {
  'use strict';

  // ------------------------------------------------------------ helpers
  function esc(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function $(id) { return document.getElementById(id); }
  function unknown(text) { return '<span class="unknown">' + (text || 'unknown') + '</span>'; }
  function val(v) { return v === null || v === undefined || v === '' ? unknown() : esc(v); }
  function placeHref(id) { return '#place/' + encodeURIComponent(id); }
  function norm(s) { return String(s || '').toLowerCase(); }
  function plural(n, one, many) { return n.toLocaleString() + ' ' + (n === 1 ? one : (many || one + 's')); }

  var GROUPS = [
    { id: 'colliery', label: 'Collieries and breakers', color: '#d4a24c', on: true },
    { id: 'village', label: 'Villages (GNIS)', color: '#8fb3d9', on: true },
    { id: 'locale', label: 'Locales (GNIS)', color: '#b5b5b5', on: false },
    { id: 'post office', label: 'Post offices (GNIS)', color: '#c9a0dc', on: false },
    { id: 'mine', label: 'Mines (GNIS)', color: '#e07a5f', on: false }
  ];
  function groupOf(p) {
    return ['village', 'locale', 'post office', 'mine'].indexOf(p.type) !== -1 ? p.type : 'colliery';
  }
  function colorOf(p) {
    var g = groupOf(p);
    return GROUPS.filter(function (x) { return x.id === g; })[0].color;
  }

  // ------------------------------------------------------------ state
  var places = [], byId = {}, records = null, sourcesById = {}, photosById = {}, railroadsById = {};
  var map = null, markers = {}, markerLayer = null;
  var groupOn = {};
  GROUPS.forEach(function (g) { groupOn[g.id] = g.on; });
  var placeShown = 150, deathShown = 100;

  function yearText(p) {
    if (p.opened_year == null && p.closed_year == null) return '';
    var a = p.opened_year == null ? '?' : (p.opened_year_approximate ? 'c. ' : '') + p.opened_year;
    var b = p.closed_year == null ? '?' : (p.closed_year_approximate ? 'c. ' : '') + p.closed_year;
    return a + '–' + b;
  }

  function sourceLink(id) {
    var s = sourcesById[id];
    if (!s) return unknown('source missing');
    return s.url ? '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.citation) + '</a>' : esc(s.citation);
  }

  // ------------------------------------------------------------ places view
  function placeMatches(p, q) {
    if (!groupOn[groupOf(p)]) return false;
    if (!q) return true;
    if (norm(p.name).indexOf(q) !== -1) return true;
    return p.other_names.some(function (n) { return norm(n).indexOf(q) !== -1; });
  }

  function renderPlaces() {
    var q = norm($('place-filter').value.trim());
    var shown = places.filter(function (p) { return placeMatches(p, q); });
    $('place-count').textContent = plural(shown.length, 'place') + (q ? ' match' : '');
    $('place-list').innerHTML = shown.slice(0, placeShown).map(function (p) {
      var alias = q && norm(p.name).indexOf(q) === -1
        ? p.other_names.filter(function (n) { return norm(n).indexOf(q) !== -1; })[0] : null;
      var meta = [p.type, yearText(p), p.status && /gone/.test(p.status) ? 'gone' : '',
        alias ? 'also “' + alias + '”' : '', p.geometry ? '' : 'no location'].filter(Boolean).join(' · ');
      return '<li><a href="' + placeHref(p.id) + '"><span>' + esc(p.name) + '</span>' +
        '<span class="meta">' + esc(meta) + '</span></a></li>';
    }).join('') || '<li class="muted small">Nothing matches.</li>';
    $('place-more').hidden = shown.length <= placeShown;

    if (markerLayer) {
      markerLayer.clearLayers();
      shown.forEach(function (p) { if (markers[p.id]) markerLayer.addLayer(markers[p.id]); });
      // keep collieries drawn on top of the GNIS dots
      shown.forEach(function (p) { if (markers[p.id] && groupOf(p) === 'colliery') markers[p.id].bringToFront(); });
    }
  }

  function buildMap() {
    if (!window.L) {
      $('map').innerHTML = '<p class="muted" style="padding:16px">The map couldn’t load (no connection to unpkg.com).</p>';
      return;
    }
    var satellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19, attribution: 'Imagery: Esri, Maxar, Earthstar Geographics'
    });
    var streets = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© OpenStreetMap contributors'
    });
    map = L.map('map', { preferCanvas: true, layers: [satellite] });
    L.control.layers({ Satellite: satellite, Streets: streets }, null, { position: 'topright' }).addTo(map);
    markerLayer = L.layerGroup().addTo(map);

    var bounds = [];
    places.forEach(function (p) {
      if (!p.geometry) return;
      var ll = [p.geometry.coordinates[1], p.geometry.coordinates[0]];
      var big = groupOf(p) === 'colliery';
      var gone = p.status && /gone/.test(p.status);
      var m = L.circleMarker(ll, {
        radius: big ? 7 : 4, weight: big ? 2 : 1, color: '#16181b',
        fillColor: colorOf(p), fillOpacity: gone ? 0.25 : 0.9
      });
      m.bindTooltip(esc(p.name) + ' <small>(' + esc(p.type) + ')</small>');
      m.on('click', function () { location.hash = placeHref(p.id); });
      markers[p.id] = m;
      if (big) bounds.push(ll);
    });
    homeBounds = bounds;
  }

  // The map is built while its view may be hidden (size 0), so fit it the first time it is shown.
  var homeBounds = [], fitted = false;
  function showMap() {
    if (!map) return;
    map.invalidateSize();
    if (fitted) return;
    fitted = true;
    if (homeBounds.length) map.fitBounds(homeBounds, { padding: [30, 30] });
    else map.setView([40.8, -76.2], 9);
  }

  function buildTypeFilter() {
    var counts = {};
    places.forEach(function (p) { counts[groupOf(p)] = (counts[groupOf(p)] || 0) + 1; });
    $('type-filter').innerHTML = GROUPS.map(function (g) {
      return '<label><input type="checkbox" value="' + esc(g.id) + '"' + (g.on ? ' checked' : '') + '>' +
        '<span class="dot" style="background:' + g.color + '"></span>' + esc(g.label) +
        '<span class="n">' + (counts[g.id] || 0).toLocaleString() + '</span></label>';
    }).join('');
    $('type-filter').addEventListener('change', function (e) {
      groupOn[e.target.value] = e.target.checked;
      placeShown = 150;
      renderPlaces();
    });
  }

  // ------------------------------------------------------------ one place
  var miniMap = null;

  function photoCard(ph) {
    var where = ph.place_ids.map(function (id) {
      return byId[id] ? '<a href="' + placeHref(id) + '">' + esc(byId[id].name) + '</a>' : esc(id);
    }).join(', ');
    var meta = [ph.date_taken ? (ph.date_approximate ? 'about ' : '') + ph.date_taken : '', ph.photographer].filter(Boolean);
    return '<figure class="photo">' +
      '<button type="button" data-photo="' + ph.id + '" aria-label="Open photo: ' + esc(ph.caption || ph.title || 'photo') + '">' +
        '<img src="' + esc(ph.file_path) + '" alt="' + esc(ph.caption || ph.title || '') + '" loading="lazy"></button>' +
      '<figcaption>' +
        '<span class="places">' + (where || unknown('no place yet')) + '</span>' +
        (ph.title ? '<strong>' + esc(ph.title) + '</strong> ' : '') + esc(ph.caption || '') +
        '<span class="credit"><span class="tag' + (ph.license_status === 'public domain' ? ' accent' : '') + '">' +
          esc(ph.license_status) + '</span>' + (meta.length ? esc(meta.join(' · ')) + ' · ' : '') + esc(ph.credit_text || '') + '</span>' +
      '</figcaption></figure>';
  }

  function renderPlace(id) {
    var p = byId[id];
    var el = $('place-detail');
    if (!p) { el.innerHTML = '<h1>Not found</h1><p>No place has the id <code>' + esc(id) + '</code>.</p>'; return; }
    var photos = p.photos.map(function (x) { return photosById[x.id]; }).filter(Boolean);
    var deaths = records.deaths.filter(function (d) { return d[4] === id; });
    var unnamed = records.unnamed_deaths.filter(function (u) { return u.place_id === id; });
    var coords = p.geometry ? p.geometry.coordinates[1].toFixed(5) + ', ' + p.geometry.coordinates[0].toFixed(5) +
      ' (' + esc(p.coordinate_confidence) + ')' : unknown('not known');

    var cos = p.companies || [];
    var isGnis = ['village', 'locale', 'post office', 'mine'].indexOf(p.type) !== -1;
    el.innerHTML =
      '<h1>' + esc(p.name) + '</h1>' +
      (p.other_names.length ? '<p class="aka">Also known as ' + p.other_names.map(esc).join(', ') + '</p>' : '') +
      (p.status_tags.length ? '<p>' + p.status_tags.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</p>' : '') +
      '<nav class="jump small">' + ['data', cos.length ? 'companies' : '', (p.history_notes || p.dates_note) ? 'info' : '',
        (yearsOf[id] || []).length ? 'years' : '', (descOf[id] || []).length ? 'inspectors' : '', 'sources']
        .filter(Boolean).map(function (s) { return '<a href="#" data-jump="sec-' + s + '">' + s.charAt(0).toUpperCase() + s.slice(1) + '</a>'; }).join(' · ') + '</nav>' +

      '<section class="block" id="sec-data"><h2>Data</h2>' +
      '<p class="muted small">Facts from the ' + (isGnis ? 'GNIS record' : 'colliery record') + '; its sources are listed under Sources. Blank means not recorded.</p>' +
      '<dl class="facts">' +
        '<dt>Type</dt><dd>' + val(p.type) + '</dd>' +
        '<dt>Opened</dt><dd>' + (p.opened_year == null ? unknown() : esc(p.opened_year) + (p.opened_year_approximate ? ' <span class="tag">estimate</span>' : '')) + '</dd>' +
        '<dt>Closed</dt><dd>' + (p.closed_year == null ? unknown() : esc(p.closed_year) + (p.closed_year_approximate ? ' <span class="tag">estimate</span>' : '')) + '</dd>' +
        '<dt>Field</dt><dd>' + val(p.field) + '</dd>' +
        '<dt>County</dt><dd>' + val(p.county) + '</dd>' +
        '<dt>Municipality</dt><dd>' + val(p.municipality) + '</dd>' +
        (p.nearest_town ? '<dt>Nearest town</dt><dd>' + esc(p.nearest_town) + '</dd>' : '') +
        (p.status ? '<dt>Today</dt><dd>' + esc(p.status) + '</dd>' : '') +
        '<dt>Latitude, longitude</dt><dd>' + coords + '</dd>' +
        (p.coordinate_source ? '<dt>Located from</dt><dd>' + esc(p.coordinate_source) + '</dd>' : '') +
        '<dt>Photos</dt><dd>' + photos.length + '</dd>' +
        (isGnis ? '' : '<dt>Named deaths</dt><dd>' + deaths.length + (deaths.length ? ' · <a href="#memorial/' + encodeURIComponent(id) + '">list</a>' : '') + '</dd>') +
      '</dl>' +
      (p.geometry ? '<div id="mini-map" class="mini-map"></div>' : '') +
      '</section>' +

      (cos.length ? '<section class="block" id="sec-companies"><h2>Companies</h2>' +
        '<p class="muted small">Who ran it, oldest first. The words in quotes are the colliery record’s own.</p>' +
        '<ol class="detail-list companies-run">' + cos.map(function (c) {
          return '<li><a href="#company/' + encodeURIComponent(c.id) + '">' + esc(c.name) + '</a>' +
            (c.record_text ? '<span class="record">“' + esc(c.record_text) + '”</span>' : '') + '</li>';
        }).join('') + '</ol></section>' : '') +

      ((p.history_notes || p.dates_note) ? '<section class="block" id="sec-info"><h2>Info</h2>' +
        (p.dates_note ? '<h3>About the dates</h3><p class="history">' + esc(p.dates_note) + '</p>' : '') +
        (p.history_notes ? '<h3>History</h3><p class="history">' + esc(p.history_notes) + '</p>' : '') +
        '</section>' : '') +

      (p.railroads.length ? '<h3>Railroads</h3><ul class="detail-list">' + p.railroads.map(function (r) {
        return '<li><a href="#railroads/' + encodeURIComponent(r.id) + '">' + esc(r.name) + '</a> (' + esc(r.relationship) + ')' + (r.notes ? ': ' + esc(r.notes) : '') + '</li>';
      }).join('') + '</ul>' : '') +
      (p.related.length ? '<h3>Related places</h3><ul class="detail-list">' + p.related.map(function (r) {
        return '<li><a href="' + placeHref(r.id) + '">' + esc(r.name) + '</a>' + (r.note ? ': ' + esc(r.note) : '') + '</li>';
      }).join('') + '</ul>' : '') +
      (photos.length ? '<h3>Photos (' + photos.length + ')</h3><div class="photo-grid">' + photos.map(photoCard).join('') + '</div>' : '') +
      (unnamed.length ? '<h3>Counted but not named</h3><p>' + unnamed.map(function (u) { return esc(u.notes); }).join(' ') + '</p>' : '') +
      yearsBlock(id) + descriptionsBlock(id) + officialsBlock(id) +
      '<section class="block" id="sec-sources"><h2>Sources</h2><ol class="detail-list">' +
        p.source_ids.map(function (s) { return '<li>' + sourceLink(s) + '</li>'; }).join('') + '</ol></section>';

    if (miniMap) { miniMap.remove(); miniMap = null; }
    if (p.geometry && window.L) {
      var ll = [p.geometry.coordinates[1], p.geometry.coordinates[0]];
      miniMap = L.map('mini-map', { scrollWheelZoom: false }).setView(ll, 15);
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19, attribution: 'Imagery: Esri, Maxar, Earthstar Geographics'
      }).addTo(miniMap);
      L.circleMarker(ll, { radius: 8, weight: 2, color: '#fff', fillColor: colorOf(p), fillOpacity: 1 }).addTo(miniMap);
    }
    document.title = p.name + ' · Anthracite Colliery Database';
  }

  // ------------------------------------------------------------ yearly figures, descriptions, officials
  var yearsOf = {}, descOf = {}, offOf = {};
  function fmt(n) { return n == null ? '' : Number(n).toLocaleString('en-US'); }
  function short(n) {
    if (n == null) return '';
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
    if (n >= 1e3) return Math.round(n / 1e3) + 'k';
    return String(n);
  }
  function yearsBlock(id) {
    var ys = yearsOf[id] || [];
    if (!ys.length) return '';
    var byYear = {};
    ys.forEach(function (r) {
      var b = byYear[r[1]] = byYear[r[1]] || { tons: 0, emp: 0, days: null, hasT: false, hasE: false, rows: [] };
      if (r[2] != null) { b.tons += r[2]; b.hasT = true; }
      if (r[4] != null) { b.emp += r[4]; b.hasE = true; }
      if (r[3] != null) b.days = Math.max(b.days || 0, r[3]);
      b.rows.push(r);
    });
    var years = Object.keys(byYear).map(Number).sort(function (a, b) { return a - b; });
    var y0 = years[0], y1 = years[years.length - 1];
    var maxT = Math.max.apply(null, years.map(function (y) { return byYear[y].tons; }).concat([1]));
    var maxE = Math.max.apply(null, years.map(function (y) { return byYear[y].emp; }).concat([1]));
    var peak = years.filter(function (y) { return byYear[y].tons === maxT; })[0];
    var peakE = years.filter(function (y) { return byYear[y].emp === maxE; })[0];
    var totalT = years.reduce(function (a, y) { return a + byYear[y].tons; }, 0);

    // chart: one slot per calendar year so gaps show as gaps
    var n = y1 - y0 + 1, W = 760, H = 230, L = 56, R = 12, T = 22, B = 42;
    var slot = (W - L - R) / n, bw = Math.max(4, Math.min(34, slot * 0.7));
    function yT(v) { return T + (H - T - B) * (1 - v / maxT); }
    function yE(v) { return T + (H - T - B) * (1 - v / maxE); }
    var grid = [0, 0.25, 0.5, 0.75, 1].map(function (f) {
      var v = maxT * f, y = yT(v).toFixed(1);
      return '<line class="grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '"/>' +
        '<text class="axis" x="' + (L - 6) + '" y="' + (+y + 4) + '" text-anchor="end">' + short(v) + '</text>';
    }).join('');
    var bars = '', labels = '', pts = [];
    var every = n > 30 ? 5 : n > 14 ? 2 : 1;
    for (var y = y0; y <= y1; y++) {
      var cx = L + (y - y0 + 0.5) * slot, b = byYear[y];
      if ((y - y0) % every === 0 || y === y1)
        labels += '<text class="axis" x="' + cx.toFixed(1) + '" y="' + (H - B + 16) + '" text-anchor="middle">' + y + '</text>';
      if (!b) { bars += '<text class="nodata" x="' + cx.toFixed(1) + '" y="' + (H - B - 4) + '" text-anchor="middle">–</text>'; continue; }
      if (b.hasT) {
        var top = yT(b.tons);
        bars += '<rect class="bar' + (y === peak ? ' peak' : '') + '" x="' + (cx - bw / 2).toFixed(1) + '" y="' + top.toFixed(1) +
          '" width="' + bw.toFixed(1) + '" height="' + (H - B - top).toFixed(1) + '"><title>' + y + ': ' + fmt(b.tons) + ' tons' +
          (b.hasE ? ', ' + fmt(b.emp) + ' employees' : '') + (b.days ? ', ' + b.days + ' days worked' : '') + '</title></rect>';
        if (slot >= 26) bars += '<text class="val" x="' + cx.toFixed(1) + '" y="' + (top - 5).toFixed(1) + '" text-anchor="middle">' + short(b.tons) + '</text>';
      }
      if (b.hasE) pts.push([cx, yE(b.emp), y, b.emp]);
    }
    var line = pts.length > 1 ? '<polyline class="emp-line" points="' + pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' ') + '"/>' : '';
    var dots = pts.map(function (p) {
      return '<circle class="emp-dot" cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="3.5"><title>' + p[2] + ': ' + fmt(p[3]) + ' employees</title></circle>';
    }).join('');
    var chart = '<figure class="years-figure"><svg class="years-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Coal produced and employees by year">' +
      grid + '<line class="base" x1="' + L + '" x2="' + (W - R) + '" y1="' + (H - B) + '" y2="' + (H - B) + '"/>' + bars + line + dots + labels + '</svg>' +
      '<figcaption><span class="key bar"></span>Tons of coal (left scale)' + (pts.length ? '<span class="key emp"></span>Employees (scaled to fit; peak ' + fmt(maxE) + ')' : '') +
      '<span class="key none">–</span>No figures that year</figcaption></figure>';

    var stats = '<div class="stat-cards">' +
      '<div class="stat"><b>' + fmt(maxT) + '</b><span>tons in ' + peak + ' (best year)</span></div>' +
      (maxE > 1 ? '<div class="stat"><b>' + fmt(maxE) + '</b><span>employees in ' + peakE + ' (most)</span></div>' : '') +
      '<div class="stat"><b>' + fmt(totalT) + '</b><span>tons across the years shown</span></div>' +
      '<div class="stat"><b>' + years.length + '</b><span>years with figures, ' + y0 + '–' + y1 + '</span></div></div>';

    var rowsHtml = ys.map(function (r) {
      var share = r[2] != null ? Math.round(r[2] / maxT * 100) : 0;
      return '<tr><td class="yr">' + r[1] + '</td><td>' + esc(r[5] || '—') + (r[9] ? ' <span class="tag">' + esc(r[9]) + '</span>' : '') +
        '</td><td class="num"><span class="inline-bar" style="width:' + share + '%"></span><span class="n">' + (r[2] != null ? fmt(r[2]) : '—') + '</span></td>' +
        '<td class="num">' + (r[3] != null ? r[3] : '—') + '</td><td class="num">' + (r[4] != null ? fmt(r[4]) : '—') + '</td>' +
        '<td class="src small">' + (r[7] ? pageLink(r[7]) : sourceLink(r[6])) +
        (r[8] ? '<details><summary>as printed</summary><code>' + esc(r[8]) + '</code><div>' + sourceLink(r[6]) + '</div></details>' : '') + '</td></tr>';
    }).join('');
    return '<section class="block" id="sec-years"><h2>Year by year</h2>' +
      '<p class="muted small">From the state mine reports’ yearly tables, read from the scans. Hover a bar for details; use “as printed” under any row to see the original line and its source.</p>' +
      stats + chart +
      '<div class="table-wrap"><table class="fact-table years"><thead><tr><th>Year</th><th>Operator</th><th class="num">Tons</th>' +
      '<th class="num">Days</th><th class="num">Employees</th><th>Page</th></tr></thead><tbody>' + rowsHtml + '</tbody></table></div></section>';
  }
  function pageLink(page) {
    var m = /^(.*?)\s*\((https?:\/\/[^)]+)\)$/.exec(page);
    if (m) return '<a href="' + esc(m[2]) + '" target="_blank" rel="noopener">' + esc(m[1] || 'scan') + '</a>';
    if (/^https?:/.test(page)) return '<a href="' + esc(page) + '" target="_blank" rel="noopener">scan</a>';
    return esc(page);
  }
  function descriptionsBlock(id) {
    var ds = descOf[id] || [];
    if (!ds.length) return '';
    return '<section class="block" id="sec-inspectors"><h2>What the inspectors saw</h2>' +
      '<p class="muted small">The state mine inspector’s own description, copied from the scanned report (public domain). Misspellings are the scan’s.</p>' +
      ds.map(function (d) {
        return '<article class="inspector"><h3>' + d.year + '</h3><blockquote>' + esc(d.text) + '</blockquote><p class="small">' +
          sourceLink(d.source_id) + '</p></article>';
      }).join('') + '</section>';
  }
  function officialsBlock(id) {
    var os = offOf[id] || [];
    if (!os.length) return '';
    return '<section class="block" id="sec-officials"><h2>Officials named</h2><ul class="detail-list">' + os.map(function (o) {
      return '<li><strong>' + esc(o.name) + '</strong>, ' + esc(o.role) + (o.year ? ' (' + o.year + ')' : '') +
        '<span class="record">“…' + esc(o.context) + '…”</span><span class="small"> ' + sourceLink(o.source_id) + '</span></li>';
    }).join('') + '</ul></section>';
  }

  // ------------------------------------------------------------ timeline
  function renderTimeline() {
    var tons = {};
    (records.years || []).forEach(function (r) {
      var t = tons[r[0]] = tons[r[0]] || {};
      if (r[2] != null) t[r[1]] = (t[r[1]] || 0) + r[2];
    });
    var Y0 = 1830, Y1 = 2010;
    function pct(y) { return ((y - Y0) / (Y1 - Y0) * 100).toFixed(3) + '%'; }
    function total(p) { var t = tons[p.id] || {}; return Object.keys(t).reduce(function (a, k) { return a + t[k]; }, 0); }
    var q = norm(($('timeline-filter') || {}).value || '');
    var cols = places.filter(function (p) {
      return groupOf(p) === 'colliery' && (p.opened_year || tons[p.id]) && (!q || norm(p.name + ' ' + p.other_names.join(' ')).indexOf(q) !== -1);
    });
    var sort = $('timeline-sort').value;
    cols.sort(sort === 'name' ? function (a, b) { return a.name.localeCompare(b.name); }
      : sort === 'tons' ? function (a, b) { return total(b) - total(a); }
      : sort === 'closed' ? function (a, b) { return (b.closed_year || 0) - (a.closed_year || 0); }
      : function (a, b) { return (a.opened_year || 9999) - (b.opened_year || 9999) || a.name.localeCompare(b.name); });
    var maxT = 1;
    Object.keys(tons).forEach(function (k) { Object.keys(tons[k]).forEach(function (y) { maxT = Math.max(maxT, tons[k][y]); }); });
    var decades = [];
    for (var d = 1840; d <= 2000; d += 10) decades.push(d);
    var gridHtml = decades.map(function (d) { return '<i class="' + (d % 50 === 0 ? 'major' : '') + '" style="left:' + pct(d) + '"></i>'; }).join('');
    var axis = '<div class="tl-row tl-axis"><span class="tl-name">' + plural(cols.length, 'colliery', 'collieries') + '</span><span class="tl-years"></span><span class="tl-track">' +
      decades.filter(function (d) { return d % 20 === 0; }).map(function (d) { return '<em style="left:' + pct(d) + '">' + d + '</em>'; }).join('') + '</span></div>';
    $('timeline').innerHTML = axis + cols.map(function (p) {
      var a = p.opened_year, b = p.closed_year, approx = p.opened_year_approximate || p.closed_year_approximate;
      var end = b || a;
      var bar = a ? '<b class="tl-bar' + (approx ? ' approx' : '') + (b ? '' : ' open-end') + '" style="left:' + pct(a) + ';width:calc(' + pct(end + 1) + ' - ' + pct(a) + ')"></b>' : '';
      var t = tons[p.id] || {};
      var spikes = Object.keys(t).map(function (y) {
        var h = Math.max(3, Math.round(16 * Math.sqrt(t[y] / maxT)));
        return '<s style="left:' + pct(+y) + ';height:' + h + 'px" title="' + y + ': ' + fmt(t[y]) + ' tons"></s>';
      }).join('');
      var span = a ? (approx && p.opened_year_approximate ? 'c. ' : '') + a + '–' + (b ? (p.closed_year_approximate ? 'c. ' : '') + b : '?') : '';
      return '<div class="tl-row"><a class="tl-name" href="' + placeHref(p.id) + '" title="' + esc(p.name) + '">' + esc(p.name.replace(/ Colliery$/, '').replace(/ \(.*\)$/, '')) +
        '</a><span class="tl-years">' + span + '</span><span class="tl-track">' + gridHtml + bar + spikes + '</span></div>';
    }).join('');
  }

  // ------------------------------------------------------------ search
  var searchIndex = null;
  function buildSearchIndex() {
    searchIndex = [];
    records.companies.forEach(function (c) {
      c.facts.forEach(function (f) { searchIndex.push({ t: c.name + ' — ' + f.label, body: f.value, href: companyHref(c.id), kind: 'Company fact' }); });
    });
    (records.descriptions || []).forEach(function (d) {
      searchIndex.push({ t: placeName(d.place_id) + ' — inspector, ' + d.year, body: d.text, href: placeHref(d.place_id), kind: 'Inspector' });
    });
    places.forEach(function (p) {
      if (p.history_notes) searchIndex.push({ t: p.name + ' — history', body: p.history_notes, href: placeHref(p.id), kind: 'Colliery' });
    });
    records.photos.forEach(function (ph) {
      searchIndex.push({ t: 'Photo: ' + (ph.caption || ph.file_path).slice(0, 80), body: (ph.caption || '') + ' ' + (ph.credit_text || ''),
        href: (ph.place_ids && ph.place_ids[0]) ? placeHref(ph.place_ids[0]) : '#photos', kind: 'Photo' });
    });
    records.deaths.forEach(function (d) {
      searchIndex.push({ t: d[1] + ' (' + d[0] + ')', body: [d[3], placeName(d[4]), d[5], d[6]].join(' '),
        href: '#person/' + encodeURIComponent(d[8]), kind: 'Memorial' });
    });
  }
  function renderSearch() {
    if (!searchIndex) buildSearchIndex();
    var q = norm($('search-q').value.trim());
    if (q.length < 2) { $('search-count').textContent = 'Type at least two letters.'; $('search-results').innerHTML = ''; return; }
    var words = q.split(/\s+/);
    var hits = searchIndex.filter(function (e) {
      var h = norm(e.t + ' ' + e.body);
      return words.every(function (w) { return h.indexOf(w) !== -1; });
    });
    $('search-count').textContent = plural(hits.length, 'result') + (hits.length > 200 ? ' (first 200 shown)' : '');
    $('search-results').innerHTML = hits.slice(0, 200).map(function (e) {
      var b = e.body || '', i = norm(b).indexOf(words[0]);
      var snip = i > 80 ? '…' + b.slice(i - 80, i + 180) + '…' : b.slice(0, 260) + (b.length > 260 ? '…' : '');
      return '<li><span class="tag">' + esc(e.kind) + '</span> <a href="' + e.href + '">' + esc(e.t) + '</a><p class="small">' + esc(snip) + '</p></li>';
    }).join('');
  }

  // ------------------------------------------------------------ charts: whole region + compare
  var COUNTY_COLORS = { 'Schuylkill': '#d4a24c', 'Northumberland': '#7fb3d5', 'Columbia': '#9ccc8a' };
  function countyOf(p) {
    var c = (p && p.county || '').replace(/ County$/, '');
    return COUNTY_COLORS[c] ? c : 'Other';
  }
  function regionTotals() {
    var by = {};
    (records.years || []).forEach(function (r) {
      var p = byId[r[0]], y = r[1];
      var b = by[y] = by[y] || { tons: 0, emp: 0, n: {}, county: {} };
      if (r[2] != null) { b.tons += r[2]; var c = countyOf(p); b.county[c] = (b.county[c] || 0) + r[2]; }
      if (r[4] != null) b.emp += r[4];
      b.n[r[0]] = true;
    });
    return by;
  }
  function svgFrame(W, H, L, T, B, max, fmtTick) {
    return [0, 0.25, 0.5, 0.75, 1].map(function (f) {
      var y = (T + (H - T - B) * (1 - f)).toFixed(1);
      return '<line class="grid" x1="' + L + '" x2="' + (W - 10) + '" y1="' + y + '" y2="' + y + '"/>' +
        '<text class="axis" x="' + (L - 6) + '" y="' + (+y + 4) + '" text-anchor="end">' + fmtTick(max * f) + '</text>';
    }).join('');
  }
  function renderRegion() {
    var by = regionTotals();
    var years = Object.keys(by).map(Number).sort(function (a, b) { return a - b; });
    if (!years.length) { $('region-chart').innerHTML = '<p class="muted">No yearly figures yet.</p>'; return; }
    var y0 = years[0], y1 = years[years.length - 1], n = y1 - y0 + 1;
    var W = 900, H = 300, L = 60, T = 20, B = 40, slot = (W - L - 10) / n, bw = Math.min(40, slot * 0.72);
    var maxT = Math.max.apply(null, years.map(function (y) { return by[y].tons; }));
    var maxE = Math.max.apply(null, years.map(function (y) { return by[y].emp; }).concat([1]));
    function yv(v, m) { return T + (H - T - B) * (1 - v / m); }
    var counties = ['Schuylkill', 'Northumberland', 'Columbia', 'Other'];
    var bars = '', labels = '', pts = [];
    years.forEach(function (y) {
      var cx = L + (y - y0 + 0.5) * slot, base = H - B, b = by[y];
      counties.forEach(function (c) {
        var v = b.county[c] || 0; if (!v) return;
        var h = (H - T - B) * v / maxT;
        bars += '<rect x="' + (cx - bw / 2).toFixed(1) + '" y="' + (base - h).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) +
          '" fill="' + (COUNTY_COLORS[c] || '#8a8f96') + '"><title>' + y + ', ' + c + ' County: ' + fmt(v) + ' tons</title></rect>';
        base -= h;
      });
      bars += '<text class="val" x="' + cx.toFixed(1) + '" y="' + (base - 5).toFixed(1) + '" text-anchor="middle">' + short(b.tons) + '</text>';
      labels += '<text class="axis" x="' + cx.toFixed(1) + '" y="' + (H - B + 16) + '" text-anchor="middle">' + y + '</text>';
      if (b.emp) pts.push([cx, yv(b.emp, maxE), y, b.emp]);
    });
    var line = pts.length > 1 ? '<polyline class="emp-line" points="' + pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' ') + '"/>' +
      pts.map(function (p) { return '<circle class="emp-dot" cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="3.5"><title>' + p[2] + ': ' + fmt(p[3]) + ' employees</title></circle>'; }).join('') : '';
    var key = counties.filter(function (c) { return years.some(function (y) { return by[y].county[c]; }); }).map(function (c) {
      return '<span class="key" style="background:' + (COUNTY_COLORS[c] || '#8a8f96') + '"></span>' + c + (c === 'Other' ? '' : ' County');
    }).join('') + '<span class="key emp"></span>Employees (scaled; peak ' + fmt(maxE) + ')';
    $('region-chart').innerHTML = '<figure class="years-figure"><svg class="years-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Coal produced by all collieries in the database, by year">' +
      svgFrame(W, H, L, T, B, maxT, short) + '<line class="base" x1="' + L + '" x2="' + (W - 10) + '" y1="' + (H - B) + '" y2="' + (H - B) + '"/>' +
      bars + line + labels + '</svg><figcaption>' + key + '</figcaption></figure>' +
      '<div class="table-wrap"><table class="fact-table years"><thead><tr><th>Year</th><th class="num">Tons</th><th class="num">Employees</th><th class="num">Collieries reporting</th>' +
      '<th class="num">Tons per worker</th></tr></thead><tbody>' + years.map(function (y) {
        var b = by[y];
        return '<tr><td class="yr">' + y + '</td><td class="num">' + fmt(b.tons) + '</td><td class="num">' + fmt(b.emp) + '</td><td class="num">' +
          Object.keys(b.n).length + '</td><td class="num">' + (b.emp ? fmt(Math.round(b.tons / b.emp)) : '—') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    renderCompare();
  }

  var CMP_COLORS = ['#d4a24c', '#7fb3d5', '#9ccc8a', '#e07a7a'];
  function compareChoices() {
    return places.filter(function (p) { return (yearsOf[p.id] || []).length; })
      .sort(function (a, b) { return a.name.localeCompare(b.name); });
  }
  function initCompare() {
    var opts = '<option value="">— choose —</option>' + compareChoices().map(function (p) {
      return '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>';
    }).join('');
    ['cmp-1', 'cmp-2', 'cmp-3', 'cmp-4'].forEach(function (id, i) {
      var s = $(id); s.innerHTML = opts;
      s.addEventListener('input', renderCompare);
    });
    var def = ['maple-hill-colliery', 'kohinoor-colliery', 'glen-burn-colliery'];
    def.forEach(function (d, i) { if (byId[d] && (yearsOf[d] || []).length) $('cmp-' + (i + 1)).value = d; });
    $('cmp-measure').addEventListener('input', renderCompare);
  }
  function renderCompare() {
    var ids = ['cmp-1', 'cmp-2', 'cmp-3', 'cmp-4'].map(function (i) { return $(i).value; }).filter(Boolean);
    var col = $('cmp-measure').value === 'emp' ? 4 : 2, unit = col === 4 ? 'employees' : 'tons';
    var series = ids.map(function (id) {
      var t = {};
      (yearsOf[id] || []).forEach(function (r) { if (r[col] != null) t[r[1]] = (t[r[1]] || 0) + r[col]; });
      return { id: id, t: t };
    });
    var all = [];
    series.forEach(function (s) { Object.keys(s.t).forEach(function (y) { all.push(+y); }); });
    if (!all.length) { $('cmp-chart').innerHTML = '<p class="muted">Choose collieries above.</p>'; return; }
    var y0 = Math.min.apply(null, all), y1 = Math.max.apply(null, all), span = Math.max(1, y1 - y0);
    var max = 1;
    series.forEach(function (s) { Object.keys(s.t).forEach(function (y) { max = Math.max(max, s.t[y]); }); });
    var W = 900, H = 300, L = 60, T = 20, B = 40;
    function x(y) { return L + (y - y0) / span * (W - L - 24) + 12; }
    function yv(v) { return T + (H - T - B) * (1 - v / max); }
    var ticks = '';
    for (var y = y0; y <= y1; y++) if ((y - y0) % (span > 20 ? 5 : 1) === 0 || y === y1)
      ticks += '<text class="axis" x="' + x(y).toFixed(1) + '" y="' + (H - B + 16) + '" text-anchor="middle">' + y + '</text>';
    var lines = series.map(function (s, i) {
      var ys = Object.keys(s.t).map(Number).sort(function (a, b) { return a - b; });
      var segs = [], cur = [];
      ys.forEach(function (y, k) {
        if (k && y - ys[k - 1] > 1) { segs.push(cur); cur = []; }
        cur.push(x(y).toFixed(1) + ',' + yv(s.t[y]).toFixed(1));
      });
      segs.push(cur);
      return segs.map(function (sg) { return '<polyline fill="none" stroke="' + CMP_COLORS[i] + '" stroke-width="2.5" stroke-linejoin="round" points="' + sg.join(' ') + '"/>'; }).join('') +
        ys.map(function (y) { return '<circle cx="' + x(y).toFixed(1) + '" cy="' + yv(s.t[y]).toFixed(1) + '" r="3.5" fill="' + CMP_COLORS[i] + '"><title>' +
          esc(placeName(s.id)) + ', ' + y + ': ' + fmt(s.t[y]) + ' ' + unit + '</title></circle>'; }).join('');
    }).join('');
    var key = series.map(function (s, i) { return '<span class="key" style="background:' + CMP_COLORS[i] + '"></span><a href="' + placeHref(s.id) + '">' + esc(placeName(s.id)) + '</a>'; }).join('');
    var yrs = [];
    for (var yy = y0; yy <= y1; yy++) yrs.push(yy);
    $('cmp-chart').innerHTML = '<figure class="years-figure"><svg class="years-chart" viewBox="0 0 ' + W + ' ' + H + '">' +
      svgFrame(W, H, L, T, B, max, short) + '<line class="base" x1="' + L + '" x2="' + (W - 10) + '" y1="' + (H - B) + '" y2="' + (H - B) + '"/>' + lines + ticks +
      '</svg><figcaption>' + key + '<span class="muted">Gaps are years without figures.</span></figcaption></figure>' +
      '<div class="table-wrap"><table class="fact-table years"><thead><tr><th>Year</th>' + series.map(function (s, i) {
        return '<th class="num"><span class="key" style="background:' + CMP_COLORS[i] + '"></span>' + esc(placeName(s.id).replace(/ Colliery$/, '')) + '</th>';
      }).join('') + '</tr></thead><tbody>' + yrs.filter(function (y) { return series.some(function (s) { return s.t[y] != null; }); }).map(function (y) {
        return '<tr><td class="yr">' + y + '</td>' + series.map(function (s) { return '<td class="num">' + (s.t[y] != null ? fmt(s.t[y]) : '—') + '</td>'; }).join('') + '</tr>';
      }).join('') + '</tbody></table></div>';
  }

  // ------------------------------------------------------------ company timeline
  function recordSpan(text, p) {
    if (!text) return null;
    var t = text.replace(/[–—]/g, '-');
    var yrs = (t.match(/\b1[789]\d\d\b|\b20[0-2]\d\b/g) || []).map(Number);
    if (!yrs.length) return null;
    var a = Math.min.apply(null, yrs), b = Math.max.apply(null, yrs);
    var approx = /c\.|about|circa|\?|mid-|early|late|s\b/.test(t);
    var openEnd = false, openStart = false;
    if (yrs.length === 1) {
      if (/\b(from|after|since|revived|leased|took)\b/i.test(t)) { b = (p && p.closed_year && p.closed_year > a) ? p.closed_year : a + 1; openEnd = !(p && p.closed_year); }
      else if (/\b(to|until|till)\b/i.test(t)) { a = (p && p.opened_year && p.opened_year < b) ? p.opened_year : b - 1; openStart = !(p && p.opened_year); }
      else b = a;
    }
    return { a: a, b: b, approx: approx, openEnd: openEnd, openStart: openStart };
  }
  function companyTimeline(places) {
    var rows = places.map(function (x) { return { x: x, s: recordSpan(x.link.record_text, x.p) }; }).filter(function (r) { return r.s; });
    if (!rows.length) return '';
    var a = Math.min.apply(null, rows.map(function (r) { return r.s.a; })), b = Math.max.apply(null, rows.map(function (r) { return r.s.b; }));
    var A = Math.floor((a - 2) / 10) * 10, Bd = Math.ceil((b + 3) / 10) * 10;
    function pct(y) { return ((y - A) / (Bd - A) * 100).toFixed(2) + '%'; }
    var ticks = [];
    var step = (Bd - A) > 60 ? 20 : 10;
    for (var d = A; d <= Bd; d += step) ticks.push(d);
    var grid = ticks.map(function (d) { return '<i style="left:' + pct(d) + '"></i>'; }).join('');
    rows.sort(function (r1, r2) { return r1.s.a - r2.s.a; });
    return '<section class="block"><h2>When it ran each colliery</h2>' +
      '<p class="muted small">Years read from each colliery record’s own words about this company. A single year (“by 1873”) shows as a short mark.</p>' +
      '<div class="timeline company-tl"><div class="tl-row tl-axis"><span class="tl-name"></span><span class="tl-years"></span><span class="tl-track">' +
      ticks.map(function (d) { return '<em style="left:' + pct(d) + '">' + d + '</em>'; }).join('') + '</span></div>' +
      rows.map(function (r) {
        var s = r.s, end = Math.max(s.b, s.a);
        return '<div class="tl-row"><a class="tl-name" href="' + placeHref(r.x.p.id) + '">' + esc(r.x.p.name.replace(/ Colliery$/, '')) + '</a>' +
          '<span class="tl-years">' + (s.a === end ? s.a : s.a + '–' + end) + '</span><span class="tl-track">' + grid +
          '<b class="tl-bar co' + (s.approx ? ' approx' : '') + (s.openEnd ? ' open-end' : '') + '" style="left:' + pct(s.a) + ';width:calc(' + pct(end + 1) + ' - ' + pct(s.a) + ')" title="' +
          esc(r.x.link.record_text) + '"></b></span></div>';
      }).join('') + '</div></section>';
  }

  // ------------------------------------------------------------ memorial: on this day
  function renderOnThisDay() {
    var now = new Date(), md = ('0' + (now.getMonth() + 1)).slice(-2) + '-' + ('0' + now.getDate()).slice(-2);
    var months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    var hits = records.deaths.filter(function (d) { return d[0].length === 10 && d[0].slice(5) === md; })
      .sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });
    var title = 'On this day, ' + months[now.getMonth()] + ' ' + now.getDate();
    if (!hits.length) { $('on-this-day').innerHTML = '<h2>' + title + '</h2><p class="muted">No one in these records died on this date.</p>'; return; }
    $('on-this-day').innerHTML = '<h2>' + title + '</h2><p class="muted small">' + plural(hits.length, 'man', 'men') + ' in these records died on this date.</p><ul class="otd">' +
      hits.map(function (d) {
        return '<li><span class="yr">' + d[0].slice(0, 4) + '</span> <a href="#person/' + encodeURIComponent(d[8]) + '">' + esc(d[1]) + '</a>' +
          (d[2] ? ', ' + esc(d[2]) : '') + (d[3] ? ', ' + esc(d[3]) : '') + ' — <a href="' + placeHref(d[4]) + '">' + esc(placeName(d[4])) + '</a>' +
          (d[5] ? '<span class="muted small"> · ' + esc(d[5]) + '</span>' : '') + '</li>';
      }).join('') + '</ul>';
  }

  // ------------------------------------------------------------ companies
  var companiesById = {};
  function companyHref(id) { return '#company/' + encodeURIComponent(id); }
  function companyLink(id) {
    var c = companiesById[id];
    return c ? '<a href="' + companyHref(id) + '">' + esc(c.name) + '</a>' : esc(id);
  }
  function factSource(f) {
    if (f.source_id) return sourceLink(f.source_id);
    var pl = byId[f.from_place_id];
    return 'Stated in the <a href="' + placeHref(f.from_place_id) + '">' + esc(pl ? pl.name : f.from_place_id) + '</a> record';
  }
  function placeName(id) { return byId[id] ? byId[id].name : id; }

  function renderCompanies() {
    var q = norm($('company-filter').value.trim());
    var factsOnly = $('company-facts-only').checked;
    var shown = records.companies.filter(function (c) {
      if (factsOnly && !c.facts.length) return false;
      if (!q) return true;
      var hay = [c.name].concat(c.names, c.places.map(function (x) { return placeName(x.place_id); })).join(' ');
      return norm(hay).indexOf(q) !== -1;
    }).sort(function (a, b) { return b.places.length - a.places.length || a.name.localeCompare(b.name); });
    $('company-count').textContent = plural(shown.length, 'company', 'companies');
    $('company-list').innerHTML = shown.map(function (c) {
      var names = c.places.slice(0, 6).map(function (x) { return esc(placeName(x.place_id)); }).join(', ');
      var more = c.places.length > 6 ? ' and ' + (c.places.length - 6) + ' more' : '';
      var tag = c.facts.length ? ' <span class="tag accent">' + plural(c.facts.length, 'cited fact') + '</span>' : '';
      return '<li><a href="' + companyHref(c.id) + '" class="co-name">' + esc(c.name) + '</a>' + tag +
        '<span class="uses">' + plural(c.places.length, 'colliery', 'collieries') + ': ' + names + more + '</span></li>';
    }).join('') || '<li class="muted">Nothing matches.</li>';
  }

  function factRow(c, f, about) {
    var extra = [];
    if (f.related_company_id && f.related_company_id !== c.id) extra.push(companyLink(f.related_company_id));
    if (f.railroad_id && railroadsById[f.railroad_id]) {
      extra.push('<a href="#railroads/' + encodeURIComponent(f.railroad_id) + '">' + esc(railroadsById[f.railroad_id].name) + '</a>');
    }
    var label = (about ? companyLink(about) + ': ' : '') + esc(f.label);
    var see = extra.length ? '<span class="see">See ' + extra.join(', ') + '</span>' : '';
    return '<tr><th scope="row">' + label + '</th><td>' + esc(f.value) + see + '</td>' +
      '<td class="src">' + factSource(f) + '</td></tr>';
  }

  function renderCompany(id) {
    var c = companiesById[id];
    var el = $('company-detail');
    if (!c) {
      el.innerHTML = '<h1>Not found</h1><p>No company has the id <code>' + esc(id) + '</code>.</p>';
      return;
    }
    var sources = {};
    c.facts.concat(c.mentioned_in).forEach(function (f) { if (f.source_id) sources[f.source_id] = true; });
    var places = c.places
      .map(function (x) { return { link: x, p: byId[x.place_id] }; })
      .filter(function (x) { return x.p; })
      .sort(function (a, b) {
        return (a.p.opened_year || 9999) - (b.p.opened_year || 9999) || a.p.name.localeCompare(b.p.name);
      });

    var html = '<h1>' + esc(c.name) + '</h1>';
    if (c.names.length) html += '<p class="aka">Also written ' + c.names.map(esc).join(', ') + '</p>';
    if (c.note) html += '<p class="aka">' + esc(c.note) + '</p>';

    html += '<section class="block"><h2>Data</h2>' +
      '<table class="fact-table"><thead><tr><th>Fact</th><th>Value</th><th>Source</th></tr></thead><tbody>' +
      '<tr><th scope="row">Collieries run</th><td>' + places.length + '</td>' +
      '<td class="src">The colliery records listed below</td></tr>' +
      c.facts.map(function (f) { return factRow(c, f); }).join('') +
      '</tbody></table>';
    if (!c.facts.length) html += '<p class="muted small">No other facts about this company have been found and checked yet.</p>';
    if (c.wikipedia_url) {
      html += '<p class="small">More on <a href="' + esc(c.wikipedia_url) + '" target="_blank" rel="noopener">Wikipedia</a>.</p>';
    }
    html += '</section>';

    html += companyTimeline(places);
    html += '<section class="block"><h2>Collieries</h2>' +
      '<p class="muted small">Each colliery this company appears in, with the colliery record’s own words about it.</p>' +
      '<ul class="detail-list companies-run">' + places.map(function (x) {
        var meta = [x.p.type, yearText(x.p)].filter(Boolean).join(' · ');
        var rec = x.link.record_text ? '<span class="record">“' + esc(x.link.record_text) + '”</span>' : '';
        return '<li><a href="' + placeHref(x.p.id) + '">' + esc(x.p.name) + '</a> <span class="muted small">' +
          esc(meta) + '</span>' + rec + '</li>';
      }).join('') + '</ul></section>';

    if (c.mentioned_in.length) {
      html += '<section class="block"><h2>Mentioned by other companies</h2><table class="fact-table"><tbody>' +
        c.mentioned_in.map(function (f) { return factRow(c, f, f.about); }).join('') + '</tbody></table></section>';
    }
    var srcIds = Object.keys(sources);
    if (srcIds.length) {
      html += '<section class="block"><h2>Sources</h2><ol class="detail-list">' +
        srcIds.map(function (s) { return '<li>' + sourceLink(s) + '</li>'; }).join('') + '</ol></section>';
    }
    el.innerHTML = html;
    document.title = c.name + ' · Anthracite Colliery Database';
  }

  // ------------------------------------------------------------ photos view
  function renderPhotos() {
    var q = norm($('photo-filter').value.trim());
    var lic = $('photo-license').value;
    var noPlace = $('photo-noplace').checked;
    var shown = records.photos.filter(function (ph) {
      if (lic && ph.license_status !== lic) return false;
      if (noPlace && ph.place_ids.length) return false;
      if (!q) return true;
      var hay = [ph.title, ph.caption, ph.credit_text, ph.file_path].concat(ph.place_ids.map(function (id) {
        return byId[id] ? byId[id].name : id;
      })).join(' ');
      return norm(hay).indexOf(q) !== -1;
    });
    $('photo-count').textContent = plural(shown.length, 'photo');
    $('photo-grid').innerHTML = shown.map(photoCard).join('') || '<p class="muted">No photos match.</p>';
  }

  function openPhoto(id) {
    var ph = photosById[id];
    if (!ph) return;
    $('lightbox-img').src = ph.file_path;
    $('lightbox-img').alt = ph.caption || ph.title || '';
    var where = ph.place_ids.map(function (pid) {
      return byId[pid] ? '<a href="' + placeHref(pid) + '">' + esc(byId[pid].name) + '</a>' : esc(pid);
    }).join(', ');
    $('lightbox-text').innerHTML = (where ? '<strong>' + where + '</strong><br>' : '') + esc(ph.caption || '') +
      '<br><span class="muted">' + esc(ph.credit_text || '') + ' · license: ' + esc(ph.license_status) +
      ' · source: ' + sourceLink(ph.source_id) + '</span>';
    $('lightbox').showModal();
  }

  // ------------------------------------------------------------ memorial view
  function deathFilter() {
    var q = norm($('death-filter').value.trim());
    var place = $('death-place').value;
    var from = parseInt($('death-from').value, 10);
    var to = parseInt($('death-to').value, 10);
    return records.deaths.filter(function (d) {
      if (place && d[4] !== place) return false;
      var y = d[0] ? parseInt(d[0].slice(0, 4), 10) : NaN;
      if (!isNaN(from) && !(y >= from)) return false;
      if (!isNaN(to) && !(y <= to)) return false;
      if (!q) return true;
      return norm(d[1] + ' ' + d[3] + ' ' + d[5] + ' ' + d[6]).indexOf(q) !== -1;
    });
  }

  function renderDeaths() {
    var rows = deathFilter();
    $('death-count').textContent = plural(rows.length, 'person', 'people');
    $('death-rows').innerHTML = rows.slice(0, deathShown).map(function (d) {
      var place = byId[d[4]];
      var src = sourcesById[d[7]];
      return '<tr><td>' + val(d[0]) + '</td><td class="name"><a href="#person/' + d[8] + '">' + esc(d[1]) + '</a></td><td>' + esc(d[2] || '') + '</td>' +
        '<td>' + esc(d[3] || '') + '</td>' +
        '<td>' + (place ? '<a href="' + placeHref(d[4]) + '">' + esc(place.name) + '</a>' : '') + '</td>' +
        '<td class="what">' + esc(d[5] || '') + (d[6] ? '<span class="note">' + esc(d[6]) + '</span>' : '') + '</td>' +
        '<td>' + (src ? (src.url ? '<a href="' + esc(src.url) + '" target="_blank" rel="noopener" title="' + esc(src.citation) + '">source</a>'
          : '<span title="' + esc(src.citation) + '">source</span>') : '') + '</td></tr>';
    }).join('') || '<tr><td colspan="7" class="muted">Nobody matches.</td></tr>';
    $('death-more').hidden = rows.length <= deathShown;
  }

  // ------------------------------------------------------------ one person
  function surname(name) {
    var words = String(name).replace(/\(.*?\)/g, '').trim().split(/\s+/);
    return norm(words[words.length - 1]);
  }

  function renderPerson(id) {
    var d = records.deaths.filter(function (x) { return String(x[8]) === String(id); })[0];
    var el = $('person-detail');
    if (!d) { el.innerHTML = '<h1>Not found</h1><p>No memorial record has the number <code>' + esc(id) + '</code>.</p>'; return; }
    var place = byId[d[4]];
    var last = surname(d[1]);
    var same = last.length > 2 ? records.deaths.filter(function (x) { return x !== d && surname(x[1]) === last; }) : [];
    var samePlace = same.filter(function (x) { return x[4] === d[4]; });
    var elsewhere = same.filter(function (x) { return x[4] !== d[4]; });
    function personItem(x) {
      return '<li><a href="#person/' + x[8] + '">' + esc(x[1]) + '</a>, ' + val(x[0]) +
        (x[4] !== d[4] && byId[x[4]] ? ', <a href="' + placeHref(x[4]) + '">' + esc(byId[x[4]].name) + '</a>' : '') +
        (x[5] ? ': ' + esc(x[5]) : '') + '</li>';
    }
    el.innerHTML =
      '<h1>' + esc(d[1]) + '</h1>' +
      '<p class="aka">Name spelled as in the source.</p>' +
      '<dl class="facts">' +
        '<dt>Date</dt><dd>' + val(d[0]) + '</dd>' +
        '<dt>Age</dt><dd>' + val(d[2]) + '</dd>' +
        '<dt>Job</dt><dd>' + val(d[3]) + '</dd>' +
        '<dt>Colliery</dt><dd>' + (place ? '<a href="' + placeHref(d[4]) + '">' + esc(place.name) + '</a>' : unknown()) + '</dd>' +
        '<dt>What happened</dt><dd>' + val(d[5]) + '</dd>' +
        (d[6] ? '<dt>Notes</dt><dd>' + esc(d[6]) + '</dd>' : '') +
        '<dt>Source</dt><dd>' + sourceLink(d[7]) + '</dd>' +
      '</dl>' +
      (samePlace.length ? '<h3>Same surname at this colliery</h3><ul class="detail-list">' + samePlace.map(personItem).join('') + '</ul>' : '') +
      (elsewhere.length ? '<h3>Same surname elsewhere</h3><ul class="detail-list">' + elsewhere.slice(0, 50).map(personItem).join('') + '</ul>' +
        (elsewhere.length > 50 ? '<p class="muted small">and ' + (elsewhere.length - 50) + ' more. Search the memorial for the rest.</p>' : '') : '') +
      (same.length ? '<p class="muted small">A shared surname doesn’t mean they were related.</p>' : '');
    document.title = d[1] + ' · Memorial · Anthracite Colliery Database';
  }

  // ------------------------------------------------------------ railroads view
  function renderRailroads() {
    $('railroad-list').innerHTML = records.railroads.map(function (r) {
      var on = places.filter(function (p) { return p.railroads.some(function (x) { return x.id === r.id; }); });
      return '<div class="rr" id="rr-' + esc(r.id) + '"><h2><a href="#railroads/' + encodeURIComponent(r.id) + '">' + esc(r.name) + '</a></h2>' +
        '<p class="muted small">' + [r.alt_names ? 'Also: ' + esc(r.alt_names) : '', r.notes ? esc(r.notes) : '']
          .filter(Boolean).join(' · ') + '</p>' +
        (on.length ? '<ul class="detail-list">' + on.map(function (p) {
          var link = p.railroads.filter(function (x) { return x.id === r.id; })[0];
          return '<li><a href="' + placeHref(p.id) + '">' + esc(p.name) + '</a> (' + esc(link.relationship) + ')' +
            (link.notes ? ': ' + esc(link.notes) : '') + '</li>';
        }).join('') + '</ul>' : '<p class="unknown">No collieries linked yet.</p>') +
        '<p class="small muted">Source: ' + sourceLink(r.source_id) + '</p></div>';
    }).join('');
  }

  // ------------------------------------------------------------ sources view
  function renderSources() {
    var q = norm($('source-filter').value.trim());
    var type = $('source-type').value;
    var shown = records.sources.filter(function (s) {
      return (!type || s.type === type) && (!q || norm(s.citation + ' ' + (s.url || '')).indexOf(q) !== -1);
    });
    $('source-count').textContent = plural(shown.length, 'source');
    $('source-list').innerHTML = shown.map(function (s) {
      var uses = [s.place_count ? plural(s.place_count, 'place') : '', s.photo_count ? plural(s.photo_count, 'photo') : '',
        s.death_count ? plural(s.death_count, 'death record') : '', s.railroad_count ? plural(s.railroad_count, 'railroad') : '']
        .filter(Boolean).join(' · ');
      return '<li><span class="tag">' + esc(s.type) + '</span> <span class="cite">' + sourceLink(s.id) + '</span>' +
        '<span class="uses">Cited by ' + (uses || 'nothing') + '</span></li>';
    }).join('');
  }

  // ------------------------------------------------------------ routing
  var VIEWS = ['places', 'place', 'companies', 'company', 'photos', 'memorial', 'person', 'railroads', 'timeline', 'charts', 'search', 'sources', 'data', 'about'];
  var TITLES = { places: '', companies: 'Companies', photos: 'Photos', memorial: 'Memorial', railroads: 'Railroads', timeline: 'Timeline', charts: 'Charts', search: 'Search', sources: 'Sources', data: 'Data', about: 'About' };

  function route() {
    var hash = decodeURIComponent(location.hash.slice(1)) || 'places';
    var parts = hash.split('/');
    var view = VIEWS.indexOf(parts[0]) !== -1 ? parts[0] : 'places';
    var arg = parts.slice(1).join('/');

    VIEWS.forEach(function (v) { $('view-' + v).hidden = v !== view; });
    document.querySelectorAll('.tabs a').forEach(function (a) {
      var v = a.getAttribute('data-view');
      if (v === view || (view === 'place' && v === 'places') || (view === 'person' && v === 'memorial') || (view === 'company' && v === 'companies')) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    document.title = (TITLES[view] ? TITLES[view] + ' · ' : '') + 'Anthracite Colliery Database';

    if (view === 'places') setTimeout(showMap, 0);
    if (view === 'place') { renderPlace(arg); window.scrollTo(0, 0); }
    if (view === 'company') { renderCompany(arg); window.scrollTo(0, 0); }
    if (view === 'timeline') renderTimeline();
    if (view === 'charts') renderRegion();
    if (view === 'search') { if (arg) $('search-q').value = arg; renderSearch(); }
    if (view === 'person') { renderPerson(arg); window.scrollTo(0, 0); }
    if (view === 'railroads') {
      document.querySelectorAll('.rr.current').forEach(function (x) { x.classList.remove('current'); });
      var target = arg && $('rr-' + arg);
      if (target) { target.classList.add('current'); target.scrollIntoView({ block: 'start' }); }
      else window.scrollTo(0, 0);
    }
    if (view === 'memorial') {
      if (arg) { $('death-place').value = arg; deathShown = 100; }
      renderOnThisDay();
      renderDeaths();
    }
  }

  // ------------------------------------------------------------ start
  function start(geo, rec) {
    records = rec;
    places = geo.features.map(function (f) { var p = f.properties; p.geometry = f.geometry; return p; });
    places.sort(function (a, b) {
      var ga = groupOf(a) === 'colliery' ? 0 : 1, gb = groupOf(b) === 'colliery' ? 0 : 1;
      return ga - gb || a.name.localeCompare(b.name);
    });
    places.forEach(function (p) { byId[p.id] = p; });
    rec.sources.forEach(function (s) { sourcesById[s.id] = s; });
    rec.photos.forEach(function (ph) { photosById[ph.id] = ph; });
    rec.railroads.forEach(function (r) { railroadsById[r.id] = r; });
    rec.companies.forEach(function (c) { companiesById[c.id] = c; });
    (rec.years || []).forEach(function (r) { (yearsOf[r[0]] = yearsOf[r[0]] || []).push(r); });
    (rec.descriptions || []).forEach(function (d) { (descOf[d.place_id] = descOf[d.place_id] || []).push(d); });
    (rec.officials || []).forEach(function (o) { (offOf[o.place_id] = offOf[o.place_id] || []).push(o); });
    $('timeline-sort').addEventListener('input', renderTimeline);
    $('timeline-filter').addEventListener('input', renderTimeline);
    initCompare();
    var searchTimer;
    $('search-q').addEventListener('input', function () { clearTimeout(searchTimer); searchTimer = setTimeout(renderSearch, 150); });

    var collieries = places.filter(function (p) { return groupOf(p) === 'colliery'; });
    $('about-totals').innerHTML = 'It holds <strong>' + plural(collieries.length, 'colliery', 'collieries') + '</strong> and ' +
      plural(places.length - collieries.length, 'other named place') + ', <strong>' + plural(rec.photos.length, 'photo') +
      '</strong>, <strong>' + plural(rec.deaths.length, 'memorial record') + '</strong>, ' +
      plural(rec.railroads.length, 'railroad') + ' and ' + plural(rec.sources.length, 'source') + '.';

    buildTypeFilter();
    buildMap();
    renderPlaces();
    renderPhotos();
    renderRailroads();
    renderCompanies();
    ['company-filter', 'company-facts-only'].forEach(function (id) { $(id).addEventListener('input', renderCompanies); });

    var types = {};
    rec.sources.forEach(function (s) { types[s.type] = true; });
    $('source-type').innerHTML += Object.keys(types).sort().map(function (t) {
      return '<option>' + esc(t) + '</option>';
    }).join('');
    renderSources();

    $('death-place').innerHTML += collieries.filter(function (p) { return p.death_count; }).map(function (p) {
      return '<option value="' + esc(p.id) + '">' + esc(p.name) + ' (' + p.death_count + ')</option>';
    }).join('');
    $('unnamed').innerHTML = rec.unnamed_deaths.map(function (u) {
      return '<li><strong>' + val(u.date) + '</strong>, ' + (byId[u.place_id] ? '<a href="' + placeHref(u.place_id) + '">' +
        esc(byId[u.place_id].name) + '</a>' : '') + ': ' + esc(u.notes) + '</li>';
    }).join('');

    $('place-filter').addEventListener('input', function () { placeShown = 150; renderPlaces(); });
    $('place-more').addEventListener('click', function () { placeShown += 300; renderPlaces(); });
    ['photo-filter', 'photo-license', 'photo-noplace'].forEach(function (id) { $(id).addEventListener('input', renderPhotos); });
    ['death-filter', 'death-place', 'death-from', 'death-to'].forEach(function (id) {
      $(id).addEventListener('input', function () { deathShown = 100; renderDeaths(); });
    });
    $('death-more').addEventListener('click', function () { deathShown += 200; renderDeaths(); });
    ['source-filter', 'source-type'].forEach(function (id) { $(id).addEventListener('input', renderSources); });
    document.addEventListener('click', function (e) {
      var j = e.target.closest('[data-jump]');
      if (j) { e.preventDefault(); var t = $(j.getAttribute('data-jump')); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      var b = e.target.closest('[data-photo]');
      if (b) openPhoto(parseInt(b.getAttribute('data-photo'), 10));
      if (e.target.closest('#lightbox a')) $('lightbox').close();
    });

    window.addEventListener('hashchange', route);
    route();
  }

  Promise.all(['data/places.geojson', 'data/records.json'].map(function (url) {
    return fetch(url, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error(url + ' ' + r.status);
      return r.json();
    });
  })).then(function (d) { start(d[0], d[1]); }).catch(function (err) {
    $('status').hidden = false;
    $('status').innerHTML = 'Could not load the data (' + esc(err.message) + '). Run <code>python db/export_geojson.py</code>, ' +
      'and open the site through <code>serve.ps1</code>, not as a file.';
  });
})();
