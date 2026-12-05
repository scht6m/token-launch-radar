// Token Launch Radar page. Plain JS, no framework, no network: reads window.RADAR from ../data.js.
// State lives in the URL hash (view, filters, sort, selected protocol) so every view is linkable.
(function () {
  'use strict';
  var D = window.RADAR;
  var $ = function (id) { return document.getElementById(id); };
  var TVL_STEPS = [0, 5e6, 25e6, 50e6, 100e6, 250e6, 1e9];
  var COLS = [
    ['rank', '#', 'num'], ['name', 'Protocol (every row: no token recorded)', ''], ['category', 'Category', ''], ['chains', 'Chains', ''],
    ['tvl_usd', 'TVL', 'num'], ['change_7d', '7d', 'num'], ['age', 'Age', 'num'],
    ['implied_value_usd', 'Implied value (low - base - high)', ''], ['verdict', 'Farm verdict: net $/h', ''], ['farm', 'Farm on', '']
  ];
  var DEFAULTS = { view: 'board', q: '', cat: '', chain: '', tvl: '0', band: '', win: '', v: '', sort: 'rank', dir: 'asc', p: '' };
  var S = {};
  // The page's own check: model.js recomputes every row from the raw snapshot fields.
  var V = window.RadarModel.verify(D);

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; });
  }
  function usd(x) {
    if (x == null) return '-';
    var a = Math.abs(x);
    if (a >= 1e9) return '$' + (x / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (x / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + (x / 1e3).toFixed(a >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K';
    if (a >= 100 || x === Math.round(x)) return '$' + Math.round(x);
    return '$' + x.toFixed(x < 1 ? 3 : 2);
  }
  function pct(x) {
    if (x == null) return '-';
    if (Math.abs(x) < 0.05) return '0.0%';
    return (x > 0 ? '+' : '') + x.toFixed(1) + '%';
  }
  function age(r) { return r.factors.age_days; }
  function ageShown(r) { return r.factors.age_days != null ? r.factors.age_days : r.factors.age_filled; }
  function ageMarker(r) { return r.factors.age_days != null ? '' : '*'; }
  // Signed dollars with cents for the farm verdict (net can be negative).
  function money(x) { return (x < 0 ? '-$' : '$') + Math.abs(x).toFixed(2); }
  function verdictBadge(v) { return '<span class="badge v-' + v.label + '">' + v.label + '</span>'; }

  function readHash() {
    S = Object.assign({}, DEFAULTS);
    location.hash.replace(/^#/, '').split('&').forEach(function (kv) {
      var i = kv.indexOf('=');
      if (i > 0) S[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1));
    });
  }
  function writeHash() {
    var parts = [];
    Object.keys(DEFAULTS).forEach(function (k) { if (S[k] !== DEFAULTS[k]) parts.push(k + '=' + encodeURIComponent(S[k])); });
    var h = '#' + parts.join('&');
    if (location.hash !== h) history.replaceState(null, '', h || '#');
    render();
  }
  function set(k, v) { S[k] = v; writeHash(); }

  // ---- filtering and sorting -------------------------------------------------------------------
  // Band: 'below' is the literal test tvl_usd < floor_usd, not "off the watchlist".
  function inBand(r, b) {
    if (b === 'watchlist') return r.watchlist;
    if (b === 'off') return !r.watchlist;
    if (b === 'below') return r.tvl_usd < D.floor_usd;
    return true;
  }
  function matches(r) {
    var q = S.q.toLowerCase();
    if (q && (r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().indexOf(q) < 0) return false;
    if (S.cat && (r.category || 'Uncategorised') !== S.cat) return false;
    if (S.chain && r.chains.indexOf(S.chain) < 0) return false;
    if (r.tvl_usd < Number(S.tvl)) return false;
    if (!inBand(r, S.band)) return false;
    if (S.win && r.factors.window !== S.win) return false;
    if (S.v && r.verdict.label !== S.v) return false;
    return true;
  }
  function sortKey(r, k) {
    if (k === 'verdict') return r.verdict.per_hour;
    if (k === 'age') return age(r) == null ? -1 : age(r);
    if (k === 'chains') return r.chains.length;
    if (k === 'farm') return r.farm.min_capital_usd;
    if (k === 'category') return r.category || '';
    if (k === 'token') return r.token_status;
    if (k === 'name') return r.name.toLowerCase();
    return r[k] == null ? -Infinity : r[k];
  }
  function visibleRows() {
    var k = S.sort, d = S.dir === 'desc' ? -1 : 1;
    return D.rows.filter(matches).sort(function (a, b) {
      var x = sortKey(a, k), y = sortKey(b, k);
      return x < y ? -d : x > y ? d : a.rank - b.rank;
    });
  }

  // ---- header ----------------------------------------------------------------------------------
  function renderHeader() {
    var wl = D.rows.filter(function (r) { return r.watchlist; }).length;
    var total = D.rows.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
    $('sub').textContent = 'Snapshot ' + D.as_of + ' · ' + D.protocols_total + ' protocols · model ' + D.model.version;
    $('stats').innerHTML = [
      [D.rows.length, 'ranked, no token recorded'], [wl + '/' + D.watchlist_size, 'watchlist covered'],
      [D.size_curve.n, 'priced protocols calibrate size'], [usd(total), 'sum of base values'],
      [V.ok + '/' + V.n + (V.ok === V.n && V.consts ? ' ✓' : ' ✗'), 'recomputed = board.json']
    ].map(function (s) { return '<div class="stat"><b>' + s[0] + '</b><span>' + s[1] + '</span></div>'; }).join('');
    var S = D.validation.size, O = D.validation.odds;
    var ok = function (b) { return b ? '<i class="ok">✓</i>' : '<i class="bad">✗</i>'; };
    $('integrity').innerHTML =
      '<b>size curve</b> LOO MAE model <b>' + S.loo.mae.toFixed(3) + '</b> vs naive <b>' + S.loo.naive_mae.toFixed(3) + '</b> ' + ok(S.loo.mae < S.loo.naive_mae) +
      ' · old→new <b>' + S.old_new.mae.toFixed(3) + '</b> vs <b>' + S.old_new.naive_mae.toFixed(3) + '</b> ' + ok(S.old_new.mae < S.old_new.naive_mae) +
      ' · <b>release odds</b> LOO AUC <b>' + O.loo.auc.toFixed(3) + '</b> Brier <b>' + O.loo.brier.toFixed(4) + '</b> vs naive <b>' + O.loo.naive_brier.toFixed(4) + '</b> ' + ok(O.loo.brier < O.loo.naive_brier) +
      ' · placebo rejected ' + ok(S.placebo.rejected && O.placebo.rejected) +
      ' · <b>' + V.ok + '/' + V.n + '</b> page recompute ' + ok(V.ok === V.n && V.consts) +
      ' · <b>' + wl + '/' + D.watchlist_size + '</b> watchlist ' + ok(wl === D.watchlist_size);
    var A = D.accounting, sum = A.reduce(function (s, g) { return s + g.n; }, 0);
    $('acct').innerHTML = '<div class="abar">' + A.map(function (g) {
      return '<i class="g-' + g.key + '" style="flex:' + g.n + '" title="' + esc(g.label) + '"></i>';
    }).join('') + '</div><div class="alegend"><b>' + sum + (sum === D.protocols_total ? ' = ' : ' ≠ ') + D.protocols_total + ' protocols</b>' + A.map(function (g) {
      return '<span><i class="g-' + g.key + '"></i><b>' + g.n + '</b> ' + esc(g.label) + '</span>';
    }).join('') + '</div>';
    $('acct').hidden = S.view !== 'board' || !!S.p;
    $('src').textContent = 'Source: ' + D.source + '. Gas figures are planning estimates per transaction, not quotes.';
    Array.prototype.forEach.call($('tabs').children, function (b) {
      b.setAttribute('aria-current', String(b.getAttribute('data-view') === S.view));
    });
  }

  // ---- filters ---------------------------------------------------------------------------------
  function options(list, cur, all) {
    return '<option value="">' + all + '</option>' + list.map(function (v) {
      return '<option' + (v === cur ? ' selected' : '') + '>' + esc(v) + '</option>';
    }).join('');
  }
  function renderFilters() {
    var f = $('filters');
    if (S.view !== 'board') { f.hidden = true; return; }
    f.hidden = false;
    var cats = {}, chains = {};
    D.rows.forEach(function (r) { cats[r.category || 'Uncategorised'] = 1; r.chains.forEach(function (c) { chains[c] = (chains[c] || 0) + 1; }); });
    var chainList = Object.keys(chains).sort(function (a, b) { return chains[b] - chains[a] || (a < b ? -1 : 1); });
    var n = D.rows.filter(matches).length;
    f.innerHTML =
      '<label>Search<input type="search" id="f-q" placeholder="name, slug or category" value="' + esc(S.q) + '"></label>' +
      '<label>Category<select id="f-cat">' + options(Object.keys(cats).sort(), S.cat, 'All categories') + '</select></label>' +
      '<label>Chain<select id="f-chain">' + options(chainList, S.chain, 'All chains') + '</select></label>' +
      '<label>Min TVL<select id="f-tvl">' + TVL_STEPS.map(function (t) {
        return '<option value="' + t + '"' + (String(t) === S.tvl ? ' selected' : '') + '>' + (t ? usd(t) + '+' : 'Any') + '</option>';
      }).join('') + '</select></label>' +
      '<label>Band<select id="f-band">' + [
        ['', 'Whole board'], ['watchlist', 'On watchlist'], ['off', 'Not on watchlist'], ['below', 'TVL below ' + usd(D.floor_usd) + ' floor']
      ].map(function (o) {
        var c = D.rows.filter(function (r) { return inBand(r, o[0]); }).length;
        return '<option value="' + o[0] + '"' + (S.band === o[0] ? ' selected' : '') + '>' + o[1] + ' (' + c + ')</option>';
      }).join('') + '</select></label>' +
      '<label>Launch window<select id="f-win">' + options(['early', 'prime', 'long-runway', 'unknown'], S.win, 'Any age') + '</select></label>' +
      '<label>Farm verdict<select id="f-v">' + [['', 'Any verdict'], ['FARM', 'FARM'], ['MARGINAL', 'MARGINAL'], ['SKIP', 'SKIP']].map(function (o) {
        var c = D.rows.filter(function (r) { return !o[0] || r.verdict.label === o[0]; }).length;
        return '<option value="' + o[0] + '"' + (S.v === o[0] ? ' selected' : '') + '>' + o[1] + ' (' + c + ')</option>';
      }).join('') + '</select></label>' +
      '<button class="reset" id="f-reset">Reset</button>' +
      '<span class="count">' + n + ' of ' + D.rows.length + ' protocols</span>';
    $('f-q').oninput = function (e) { S.q = e.target.value; clearTimeout(renderFilters.t); renderFilters.t = setTimeout(writeHash, 150); };
    [['f-cat', 'cat'], ['f-chain', 'chain'], ['f-tvl', 'tvl'], ['f-band', 'band'], ['f-win', 'win'], ['f-v', 'v']].forEach(function (p) {
      $(p[0]).onchange = function (e) { set(p[1], e.target.value); };
    });
    $('f-reset').onclick = function () { var v = S.view; S = Object.assign({}, DEFAULTS); S.view = v; writeHash(); };
  }

  // ---- board -----------------------------------------------------------------------------------
  function valueCell(r, max) {
    var w = function (x) { return Math.max(1, Math.min(100, Math.sqrt(x / max) * 100)); };
    return '<span class="vbar"><span class="rng" style="left:' + w(r.implied_low_usd) + '%;width:' + Math.max(1, w(r.implied_high_usd) - w(r.implied_low_usd)) + '%"></span>' +
      '<span class="fill" style="width:' + w(r.implied_value_usd) + '%"></span></span>' +
      '<span class="vcell">' + usd(r.implied_value_usd) + '</span> <span class="note">' + usd(r.implied_low_usd) + ' to ' + usd(r.implied_high_usd) + '</span>';
  }
  // Watchlist or OFF-LIST (the watchlist is a floor, not a ceiling), plus the parent-token flag.
  function listBadges(r) {
    return (r.watchlist ? '<span class="badge b-wl">watchlist</span>' : '<span class="badge b-off" title="Not on the watchlist: records no token and passes the same wrapper rules, without the TVL floor">off-list</span>') +
      (r.parent ? '<span class="badge b-par" title="Name matches ' + esc(r.parent) + ', whose token trades: base value x ' + D.model.parent_discount + '">parent token trades</span>' : '');
  }
  function renderBoard() {
    var rows = visibleRows();
    var max = D.rows[0].implied_high_usd;
    var head = COLS.map(function (c) {
      var s = S.sort === c[0] ? (S.dir === 'asc' ? 'ascending' : 'descending') : 'none';
      return '<th data-k="' + c[0] + '" class="' + c[2] + '" aria-sort="' + s + '">' + c[1] + '</th>';
    }).join('');
    var body = rows.map(function (r) {
      var ch = r.change_7d;
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === S.p ? ' class="sel"' : '') + '>' +
        '<td class="num rank">' + r.rank + '</td>' +
        '<td class="nm"><span class="pname">' + esc(r.name) + '</span>' + listBadges(r) +
        '<span class="badge b-' + r.factors.window + '">' + r.factors.window + '</span></td>' +
        '<td>' + esc(r.category || 'Uncategorised') + '</td>' +
        '<td class="chains" title="' + esc(r.chains.join(', ')) + '">' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</td>' +
        '<td class="num">' + usd(r.tvl_usd) + '</td>' +
        '<td class="num ' + (ch > 0 ? 'up' : ch < 0 ? 'down' : '') + '">' + pct(ch) + '</td>' +
        '<td class="num">' + (age(r) == null ? '-' : age(r) + 'd') + '</td>' +
        '<td class="vc">' + valueCell(r, max) + '</td>' +
        '<td>' + verdictBadge(r.verdict) + ' <span class="vnum">' + money(r.verdict.per_hour) + '/h</span></td>' +
        '<td title="deposit ' + usd(r.farm.min_capital_usd) + '">' + esc(r.farm.chain) + '</td></tr>';
    }).join('');
    var off = D.rows.filter(function (r) { return !r.watchlist; }).length, par = D.rows.filter(function (r) { return r.parent; }).length;
    $('view').innerHTML = '<p class="note lead">The ' + D.watchlist_size + ' watchlist slugs are a floor, not a ceiling: the ' + off + ' <span class="badge b-off">off-list</span> rows record no token and pass the same wrapper rules, only without the ' + usd(D.floor_usd) + ' TVL floor. ' +
      par + ' rows marked <span class="badge b-par">parent token trades</span> share a first name word with a protocol whose token already trades; their base value is multiplied by ' + D.model.parent_discount + ' (value tends to accrue to the parent token).</p>' +
      '<table id="board"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>' +
      (rows.length ? '' : '<p class="note">No protocol matches these filters.</p>');
    Array.prototype.forEach.call($('view').querySelectorAll('th'), function (th) {
      th.onclick = function () {
        var k = th.getAttribute('data-k');
        if (S.sort === k) S.dir = S.dir === 'asc' ? 'desc' : 'asc';
        else { S.sort = k; S.dir = k === 'rank' || k === 'name' || k === 'category' ? 'asc' : 'desc'; }
        writeHash();
      };
    });
    Array.prototype.forEach.call($('view').querySelectorAll('tbody tr'), function (tr) {
      tr.onclick = function () { set('p', tr.getAttribute('data-slug')); };
    });
  }

  // ---- detail ----------------------------------------------------------------------------------
  // Is the plan worth the time: drop minus costs over hands-on hours, with every assumption named.
  function verdictBox(r) {
    var v = r.verdict, R = D.verdict_rules, pv = V.bySlug[r.slug] && V.bySlug[r.slug].verdict, same = pv && JSON.stringify(pv) === JSON.stringify(v);
    var cell = function (k, x, n) { return '<div><span>' + k + '</span><b>' + x + '</b>' + (n ? '<i>' + n + '</i>' : '') + '</div>'; };
    return '<div class="verdict v-' + v.label + '"><h3>Farm verdict ' + verdictBadge(v) + '</h3><div class="vgrid">' +
      cell('Deposit', usd(v.deposit), 'plan minimum') +
      cell('Expected drop', money(v.drop), 'base x ' + R.airdrop_share * 100 + '% x deposit / TVL') +
      cell('Costs', money(v.cost), 'gas ' + money(v.gas) + ' + T-bill ' + money(v.opportunity)) +
      cell('Net', money(v.net), (v.minutes / 60).toFixed(1) + ' h hands-on') +
      cell('Net per hour', money(v.per_hour) + '/h', 'FARM at $' + R.farm_per_hour + '/h') + '</div>' +
      '<p class="note">' + (v.label === 'FARM' ? 'Clears the hourly bar at the minimum deposit.' : v.farm_at_deposit === null ? 'Each extra dollar earns less than T-bills here: no deposit size makes it FARM.' : 'The same plan would clear $' + R.farm_per_hour + '/h from a ~' + usd(v.farm_at_deposit) + ' deposit (drop and T-bill cost scale with the deposit; gas and time do not).') +
      ' Opportunity cost: ' + R.tbill_rate * 100 + '%/yr T-bills over ' + r.farm.weeks + ' weeks. The ' + R.airdrop_share * 100 + '% airdrop share is an assumption, not a promise.</p>' +
      (pv ? '<p class="recheck ' + (same ? 'ok' : 'bad') + '">page recompute ' + (same ? '✓' : '✗') + ' model.js farmOf(): ' + pv.label + ' ' + money(pv.per_hour) + '/h ' + (same ? '= board.json' : '≠ board.json') + '</p>' : '') + '</div>';
  }
  // A full-width page of its own (#p=<slug>), so the board is never covered by a drawer.
  function renderDetail(r) {
    var el = $('view');
    var f = r.factors, fm = r.farm;
    var ageTxt = f.age_days == null ? '~' + Math.round(f.age_filled) + ' days (no listing day: cluster median)' : f.age_days + ' days tracked with no token recorded';
    var sizeKept = D.size_curve.included;
    var oddsKept = D.odds_model.included;
    var kept = function (list, t, why) { return list.indexOf(t) >= 0 ? why : 'not kept: switched off by the leave-one-out ablation (' + why + ')'; };
    var pctOdds = (f.odds * 100).toFixed(1) + '%';
    var fac = [
      ['TVL', usd(r.tvl_usd), 'DefiLlama record', 1],
      ['7d change', pct(r.change_7d), kept(sizeKept, 'change', 'size curve') + '; ' + kept(oddsKept, 'change', 'release odds'), Math.min(1, Math.abs((r.change_7d || 0) / 100))],
      ['age', ageTxt, kept(sizeKept, 'age', 'size curve') + '; ' + kept(oddsKept, 'age', 'release odds'), Math.min(1, (f.age_filled || 0) / 1500)],
      ['chains', r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's'), kept(oddsKept, 'chains', 'release odds'), Math.min(1, r.chains.length / 8)],
      ['release odds P(token)', pctOdds, 'logistic regression fitted to has-token label of all ' + D.odds_model.n + ' protocols (' + D.odds_model.n_pos + ' with token); features: ' + oddsKept.join(', '), f.odds],
      ['fitted market cap (med)', usd(r.fitted_mcap_med), 'size curve on ' + D.size_curve.n + ' priced protocols; log10 mcap = ' + f.log_mcap.toFixed(2), r.fitted_mcap_med / D.rows[0].fitted_mcap_med],
      ['x parent discount', f.discount.toFixed(3), r.parent ? 'name matches ' + r.parent + ', whose token trades: ' + D.model.parent_discount : 'no protocol with a traded token shares its first name word', f.discount],
      ['= implied value', usd(r.implied_value_usd), 'odds x fitted_mcap x discount; rank ' + r.rank + ' of ' + D.rows.length + ', #' + r.peer.rank + ' of ' + r.peer.of + ' ' + (r.category || 'uncategorised'), r.implied_value_usd / D.rows[0].implied_value_usd]
    ];
    var pv = V.bySlug[r.slug];
    var same = pv.base === r.implied_value_usd && pv.low === r.implied_low_usd && pv.high === r.implied_high_usd;
    var check = '<p class="recheck ' + (same ? 'ok' : 'bad') + '">page recompute ' + (same ? '✓' : '✗') + ' model.js impliedOf() from the raw record: $' + pv.base + ' (low $' + pv.low + ', high $' + pv.high + ') ' + (same ? '= board.json' : '≠ board.json $' + r.implied_value_usd) + '</p>';
    var raw = JSON.stringify({ slug: r.slug, name: r.name, category: r.category, chains: r.chains, tvl_usd: r.tvl_usd, change_7d: r.change_7d, listed_at: r.listed_at, token: r.token_status }, null, 1);
    el.innerHTML = '<div class="dpage"><div class="dhead"><button class="close" id="d-close">&larr; Back to board</button>' +
      '<h2>' + esc(r.name) + listBadges(r) + '<span class="badge b-' + f.window + '">' + f.window + '</span></h2>' +
      '<p class="meta">Rank ' + r.rank + ' of ' + D.rows.length + ' · <span class="badge b-fam">' + esc(r.category || 'Uncategorised') + '</span> · ' + esc(r.chains.join(', ')) + ' · DefiLlama records no token</p></div>' +
      '<div class="dcol"><div class="range"><div><span>Low</span><b>' + usd(r.implied_low_usd) + '</b></div><div class="base"><span>Base implied value</span><b>' + usd(r.implied_value_usd) + '</b></div><div><span>High</span><b>' + usd(r.implied_high_usd) + '</b></div></div>' +
      '<h3>Why this value</h3><table class="factors">' + fac.map(function (x) {
        return '<tr><td>' + x[0] + '</td><td class="num">' + x[1] + '</td><td><div class="fbar"><i style="width:' + Math.min(100, x[3] * 100) + '%"></i></div></td><td class="note">' + esc(x[2]) + '</td></tr>';
      }).join('') + '</table>' + check +
      '<h3>Record (snapshot ' + D.as_of + ')</h3><div class="raw">' + esc(raw) + '</div></div>' +
      '<div class="dcol">' + verdictBox(r) + '<h3>Farm plan</h3><div class="chips">' +
      '<span class="chip">chain <b>' + esc(fm.chain) + '</b></span><span class="chip">min capital <b>' + usd(fm.min_capital_usd) + '</b></span>' +
      '<span class="chip">gas <b>' + usd(fm.gas_total_usd) + '</b> / ' + fm.tx_total + ' tx</span><span class="chip">every <b>' + fm.cadence + '</b></span><span class="chip"><b>' + fm.weeks + '</b> weeks</span></div>' +
      '<ol class="steps">' + r.farm_steps.map(function (s) {
        var m = /\s(\(~\d+ min[^)]*\))$/.exec(s);
        return '<li>' + (m ? esc(s.slice(0, m.index)) + ' <span class="t">' + esc(m[1]) + '</span>' : esc(s)) + '</li>';
      }).join('') + '</ol></div></div>';
    $('d-close').onclick = function () { set('p', ''); };
  }
  function selected() { return S.p ? D.rows.filter(function (x) { return x.slug === S.p; })[0] : null; }

  // ---- model, live, set aside ------------------------------------------------------------------
  // The size curve and the release-odds model, with their leave-one-out and old→new honesty panels
  // side by side. Every term kept only if dropping it raises leave-one-out error (ablation).
  function honestyCard() {
    var M = D.validation;
    var sizeRow = function (name, m, baseline) {
      var cls = m.mae < baseline ? 'ok' : 'bad';
      return '<tr><td>' + name + '</td><td class="num">' + m.mae.toFixed(3) + '</td><td class="num">' + baseline.toFixed(3) + '</td><td class="num">' + (m.spearman != null ? m.spearman.toFixed(3) : '-') + '</td><td class="' + cls + '">' + (m.mae < baseline ? '✓' : '✗') + '</td></tr>';
    };
    var oddsRow = function (name, m, baseline) {
      var cls = m.brier < baseline ? 'ok' : 'bad';
      return '<tr><td>' + name + '</td><td class="num">' + m.brier.toFixed(4) + '</td><td class="num">' + baseline.toFixed(4) + '</td><td class="num">' + (m.auc != null ? m.auc.toFixed(3) : '-') + '</td><td class="' + cls + '">' + (m.brier < baseline ? '✓' : '✗') + '</td></tr>';
    };
    var S = M.size, O = M.odds;
    return '<div class="card"><h2>Honesty panel: leave-one-out and old→new</h2><p class="note">The size curve is leave-one-out tested across all ' + D.size_curve.n + ' priced protocols, and separately refit on the oldest 70% by listed_at and scored on the youngest 30% (old→new). The release-odds model is tested the same way across all ' + D.odds_model.n + ' protocols. Both compare to a snapshot-level naive baseline (size: TVL × global median mcap/TVL; odds: the base rate of the training fold).</p>' +
      '<h3>Size curve · log10(mcap), lower median |log10 err| is better</h3>' +
      '<table><thead><tr><th>Test</th><th class="num">Model MAE</th><th class="num">Naive MAE</th><th class="num">Spearman</th><th>Beats naive</th></tr></thead><tbody>' +
      sizeRow('leave-one-out (n=' + S.loo.n + ')', S.loo, S.loo.naive_mae) +
      sizeRow('old→new (train=' + S.old_new.fold_n[0] + ', test=' + S.old_new.fold_n[1] + ')', S.old_new, S.old_new.naive_mae) +
      '</tbody></table>' +
      '<p class="note">MAE ' + S.loo.mae.toFixed(3) + ' means a typical prediction is off by a factor of ~' + Math.pow(10, S.loo.mae).toFixed(1) + 'x; residual quartiles (p25 ' + D.size_curve.residual_q.p25.toFixed(3) + ', p75 ' + D.size_curve.residual_q.p75.toFixed(3) + ') give each row\'s low/high band.</p>' +
      '<h3>Release odds · Brier (lower is better) and AUC (higher is better)</h3>' +
      '<table><thead><tr><th>Test</th><th class="num">Model Brier</th><th class="num">Naive Brier</th><th class="num">AUC</th><th>Beats naive</th></tr></thead><tbody>' +
      oddsRow('leave-one-out (n=' + O.loo.n + ')', O.loo, O.loo.naive_brier) +
      oddsRow('old→new (train=' + O.old_new.fold_n[0] + ', test=' + O.old_new.fold_n[1] + ')', O.old_new, O.old_new.naive_brier) +
      '</tbody></table>' +
      '<p class="note">The old→new split on odds is unflattering by design: it refits only on protocols with a listing date and scores on the youngest 30%, so the training base rate ends up higher than on the test fold, and the naive baseline (base rate 0.5) is strong here. The leave-one-out test still clears it comfortably.</p></div>';
  }
  function ablationCard() {
    var SA = D.validation.size.ablation, OA = D.validation.odds.ablation;
    var SK = D.validation.size.kept, OK = D.validation.odds.kept;
    var sizeTbl = function (a) {
      var header = '<tr class="sep"><td>full model</td><td class="num">' + a.full_mae.toFixed(3) + '</td><td class="num">-</td></tr>';
      var rows = a.rows.map(function (x) {
        var tag = x.kept ? '<span class="badge b-prime">kept</span>' : '<span class="badge b-off">drop</span>';
        return '<tr><td>without ' + esc(x.feature) + ' ' + tag + '</td><td class="num">' + x.mae.toFixed(3) + '</td><td class="num">' + (x.delta > 0 ? '+' : '') + x.delta.toFixed(3) + '</td></tr>';
      }).join('');
      return '<table><thead><tr><th>Setting</th><th class="num">LOO MAE</th><th class="num">delta vs full</th></tr></thead><tbody>' + header + rows + '</tbody></table>';
    };
    var oddsTbl = function (a) {
      var header = '<tr class="sep"><td>full model</td><td class="num">' + a.full_brier.toFixed(4) + '</td><td class="num">-</td></tr>';
      var rows = a.rows.map(function (x) {
        var tag = x.kept ? '<span class="badge b-prime">kept</span>' : '<span class="badge b-off">drop</span>';
        return '<tr><td>without ' + esc(x.feature) + ' ' + tag + '</td><td class="num">' + x.brier.toFixed(4) + '</td><td class="num">' + (x.delta > 0 ? '+' : '') + x.delta.toFixed(4) + '</td></tr>';
      }).join('');
      return '<table><thead><tr><th>Setting</th><th class="num">LOO Brier</th><th class="num">delta vs full</th></tr></thead><tbody>' + header + rows + '</tbody></table>';
    };
    return '<div class="card"><h2>Ablation: every term fitted and tested held-out</h2>' +
      '<p class="note">A feature is kept only when dropping it raises the leave-one-out error (positive delta). The score function uses the kept set; dropped features arrive as β=0 so the dot product stays correct.</p>' +
      '<h3>Size curve · kept: ' + SK.join(' + ') + '</h3>' + sizeTbl(SA) +
      '<h3>Release odds · kept: ' + OK.join(' + ') + '</h3>' + oddsTbl(OA) + '</div>';
  }
  function placeboCard() {
    var S = D.validation.size.placebo, O = D.validation.odds.placebo;
    var row = function (name, p) {
      return '<tr><td>' + name + '</td><td class="num">' + p.full_metric.toFixed(name.indexOf('size') >= 0 ? 3 : 4) + '</td><td class="num">' + p.placebo_metric.toFixed(name.indexOf('size') >= 0 ? 3 : 4) + '</td><td class="num">' + (p.delta > 0 ? '+' : '') + p.delta.toFixed(name.indexOf('size') >= 0 ? 3 : 4) + '</td><td class="' + (p.rejected ? 'ok' : 'bad') + '">' + (p.rejected ? '✓ rejected' : '✗ helped') + '</td></tr>';
    };
    return '<div class="card"><h2>Placebo check: a slug-seeded random feature must be rejected</h2>' +
      '<p class="note">The placebo is a feature whose value is a deterministic hash of each protocol\'s slug, added on top of the production feature set. A sound model should not get better with it.</p>' +
      '<table><thead><tr><th>Model</th><th class="num">Full metric</th><th class="num">With placebo</th><th class="num">Delta</th><th>Verdict</th></tr></thead><tbody>' +
      row('size curve (MAE)', S) +
      row('release odds (Brier)', O) +
      '</tbody></table></div>';
  }
  function renderModel() {
    var M = D.model, S = D.size_curve, O = D.odds_model;
    var b = S.beta;
    var betaLabel = ['β0 intercept', 'β1 log10(TVL)', 'β2 clip(change_7d/100, -0.9, 5)', 'β3 log10(age+30)'];
    var rowsS = b.map(function (v, i) { return '<tr><td>' + betaLabel[i] + '</td><td class="num">' + v.toFixed(4) + '</td></tr>'; }).join('');
    var rowsSCat = Object.keys(S.cat_offset).filter(function (k) { return S.cat_n[k] > 0 && Math.abs(S.cat_offset[k]) > 1e-9; }).sort().map(function (k) {
      return '<tr><td>' + esc(k) + '</td><td class="num">' + S.cat_n[k] + '</td><td class="num">' + S.cat_offset[k].toFixed(3) + '</td></tr>';
    }).join('') || '<tr><td colspan="3" class="note">All category offsets were shrunk to 0 by the small-sample k=' + M.shrink_k + ' rule.</td></tr>';
    var oLabel = ['β0 intercept', 'β1 log10(TVL)', 'β2 clip(change_7d/100)', 'β3 log10(age+30)', 'β4 log10(chains+1)'];
    var rowsO = O.beta.map(function (v, i) { return '<tr><td>' + (oLabel[i] || 'β' + i) + '</td><td class="num">' + v.toFixed(4) + '</td></tr>'; }).join('');
    var gas = Object.keys(D.gas_usd).sort(function (a, c) { return D.gas_usd[a] - D.gas_usd[c]; }).map(function (k) { return '<span class="chip">' + esc(k) + ' <b>' + usd(D.gas_usd[k]) + '</b></span>'; }).join('');
    $('view').innerHTML = '<div class="cards">' +
      '<div class="card"><h2>Implied value (scoreProtocol)</h2><div class="formula">implied = release_odds &times; fitted_market_cap &times; parent_discount</div>' +
      '<p class="note">Rule (' + esc(M.rule) + '). Low/high = release_odds &times; e^(log_mcap &plusmn; residual_q.p25/p75) &times; parent_discount; parent discount = ' + M.parent_discount + '. No protocol name is special-cased; every term is fitted from the snapshot.</p></div>' +
      '<div class="card"><h2>Size curve (fitSizeCurve): log10(mcap) = Xβ + cat_offset</h2>' +
      '<table><thead><tr><th>Term</th><th class="num">β</th></tr></thead><tbody>' + rowsS + '</tbody></table>' +
      '<p class="note">Fitted on the ' + S.n + ' priced protocols with a closed-form OLS (Gauss elimination, tiny ridge 1e-6). Included features: <b>' + S.included.join(', ') + '</b>; dropped features arrive as β=0 so the dot product stays correct. Residual quartiles used for the low/high band: p25 ' + S.residual_q.p25.toFixed(3) + ', p75 ' + S.residual_q.p75.toFixed(3) + '.</p>' +
      '<h3>Category offsets (shrunk to 0 with n/(n+' + M.shrink_k + '))</h3>' +
      '<table><thead><tr><th>Category</th><th class="num">n priced</th><th class="num">offset</th></tr></thead><tbody>' + rowsSCat + '</tbody></table></div>' +
      '<div class="card"><h2>Release odds (fitReleaseOdds): logit P(has_token) = Xβ + cat_offset</h2>' +
      '<table><thead><tr><th>Term</th><th class="num">β</th></tr></thead><tbody>' + rowsO + '</tbody></table>' +
      '<p class="note">Fitted on all ' + O.n + ' protocols (' + O.n_pos + ' with a recorded token) via Newton-Raphson IRLS with L2 ridge ' + M.odds_l2 + '; ' + O.iters + ' iterations' + (O.converged ? ' (converged)' : ' (max reached)') + '. Features: <b>' + O.included.join(', ') + '</b>. Ground truth: gecko_id != null OR symbol != null (the watchlist 40 are all false).</p></div>' +
      honestyCard() + ablationCard() + placeboCard() +
      '<div class="card"><h2>Farm verdict (farmVerdict)</h2><div class="formula">drop = implied x ' + D.verdict_rules.airdrop_share + ' x deposit / TVL<br>cost = gas + deposit x ' + D.verdict_rules.tbill_rate + ' x weeks/52<br>net/h = (drop - cost) / (minutes/60)</div>' +
      '<p class="note">Deposit = the plan\'s minimum capital. ' + D.verdict_rules.airdrop_share * 100 + '% airdrop share and a ' + D.verdict_rules.tbill_rate * 100 + '%/yr T-bill alternative are assumptions. FARM: net at or above $' + D.verdict_rules.farm_per_hour + '/h; MARGINAL: net above 0 below that; SKIP: net 0 or less.</p>' +
      '<div class="chips">' + ['FARM', 'MARGINAL', 'SKIP'].map(function (l) { return '<span class="chip">' + l + ' <b>' + D.rows.filter(function (r) { return r.verdict.label === l; }).length + '</b></span>'; }).join('') + '</div></div>' +
      '<div class="card"><h2>Farm plan costs (farmPlan)</h2><p class="note">Farm chain = cheapest of the first three listed chains. Transactions = 3 setup + monthly cadence x weeks. Min capital keeps gas under 5% of the position.</p><div class="chips">' + gas + '</div></div>' +
      '</div>';
  }
  function renderLive() {
    $('view').innerHTML = '<p class="note">Protocols whose DefiLlama record carries a token with a market cap. They are not ranked: their market cap is the market\'s own value, and their mcap/TVL ratios calibrate the model.</p>' +
      '<table><thead><tr><th>Protocol</th><th>Symbol</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">mcap/TVL</th></tr></thead><tbody>' +
      D.live.map(function (l) {
        return '<tr><td class="pname">' + esc(l.name) + '<span class="badge b-live">live</span></td><td>' + esc(l.symbol || '-') + '</td><td>' + esc(l.category || '-') + '</td><td class="num">' + usd(l.tvl_usd) + '</td><td class="num">' + usd(l.mcap_usd) + '</td><td class="num">' + l.ratio.toFixed(3) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }
  function renderAside() {
    $('view').innerHTML = '<p class="note">Protocols that record no token but look like a product of a token that already trades (bridges, liquid staking, exchange wallets, versioned or wrapped names). Left off the board; none is on the watchlist.</p>' +
      '<table><thead><tr><th>Protocol</th><th class="num">TVL</th><th>Reason</th></tr></thead><tbody>' +
      D.set_aside.map(function (a) { return '<tr><td>' + esc(a.name) + '</td><td class="num">' + usd(a.tvl_usd) + '</td><td class="note">' + esc(a.reason) + '</td></tr>'; }).join('') + '</tbody></table>';
  }

  function render() {
    renderHeader();
    renderFilters();
    var r = selected();
    if (r) { $('filters').hidden = true; renderDetail(r); window.scrollTo(0, 0); }
    else if (S.view === 'model') renderModel();
    else if (S.view === 'live') renderLive();
    else if (S.view === 'aside') renderAside();
    else renderBoard();
  }

  Array.prototype.forEach.call($('tabs').children, function (b) {
    b.onclick = function () { S.p = ''; set('view', b.getAttribute('data-view')); };
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && S.p) set('p', ''); });
  window.addEventListener('hashchange', function () { readHash(); render(); });
  readHash();
  render();
})();
