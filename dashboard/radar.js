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
      [D.calibration.global_n, 'priced protocols calibrate'], [usd(total), 'sum of base values'],
      [V.ok + '/' + V.n + (V.ok === V.n && V.consts ? ' ✓' : ' ✗'), 'recomputed = board.json']
    ].map(function (s) { return '<div class="stat"><b>' + s[0] + '</b><span>' + s[1] + '</span></div>'; }).join('');
    var H = D.held_out, ok = function (b) { return b ? '<i class="ok">✓</i>' : '<i class="bad">✗</i>'; };
    $('integrity').innerHTML =
      '<b>held-out error</b> model <b>' + H.model_err.toFixed(3) + '</b> vs naive <b>' + H.naive_err.toFixed(3) + '</b> ' + ok(H.model_err < H.naive_err) +
      ' <span>(median |log10 pred/mcap|, ' + H.n + ' priced, 2 folds; Spearman ' + H.model_rho.toFixed(2) + ' vs ' + H.naive_rho.toFixed(2) + ')</span> · ' +
      '<b>' + V.ok + '/' + V.n + '</b> recomputed in page ' + ok(V.ok === V.n && V.consts) + ' · held-out recomputed in page ' + ok(V.held_out_same) + ' · ' +
      '<b>' + wl + '/' + D.watchlist_size + '</b> watchlist ' + ok(wl === D.watchlist_size);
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
    var v = r.verdict, R = D.verdict_rules, pv = V.bySlug[r.slug].verdict, same = JSON.stringify(pv) === JSON.stringify(v);
    var cell = function (k, x, n) { return '<div><span>' + k + '</span><b>' + x + '</b>' + (n ? '<i>' + n + '</i>' : '') + '</div>'; };
    return '<div class="verdict v-' + v.label + '"><h3>Farm verdict ' + verdictBadge(v) + '</h3><div class="vgrid">' +
      cell('Deposit', usd(v.deposit), 'plan minimum') +
      cell('Expected drop', money(v.drop), 'base x ' + R.airdrop_share * 100 + '% x deposit / TVL') +
      cell('Costs', money(v.cost), 'gas ' + money(v.gas) + ' + T-bill ' + money(v.opportunity)) +
      cell('Net', money(v.net), (v.minutes / 60).toFixed(1) + ' h hands-on') +
      cell('Net per hour', money(v.per_hour) + '/h', 'FARM at $' + R.farm_per_hour + '/h') + '</div>' +
      '<p class="note">' + (v.label === 'FARM' ? 'Clears the hourly bar at the minimum deposit.' : v.farm_at_deposit === null ? 'Each extra dollar earns less than T-bills here: no deposit size makes it FARM.' : 'The same plan would clear $' + R.farm_per_hour + '/h from a ~' + usd(v.farm_at_deposit) + ' deposit (drop and T-bill cost scale with the deposit; gas and time do not).') +
      ' Opportunity cost: ' + R.tbill_rate * 100 + '%/yr T-bills over ' + r.farm.weeks + ' weeks. The ' + R.airdrop_share * 100 + '% airdrop share is an assumption, not a promise.</p>' +
      '<p class="recheck ' + (same ? 'ok' : 'bad') + '">page recompute ' + (same ? '✓' : '✗') + ' model.js farmOf(): ' + pv.label + ' ' + money(pv.per_hour) + '/h ' + (same ? '= board.json' : '≠ board.json') + '</p></div>';
  }
  // A full-width page of its own (#p=<slug>), so the board is never covered by a drawer.
  function renderDetail(r) {
    var el = $('view');
    var f = r.factors, fm = r.farm;
    var kept = function (t, why) { return D.ablation.kept.indexOf(t) >= 0 ? why : 'not kept: switched off by the held-out ablation, so 1 (' + why + ')'; };
    var fac = [
      ['TVL', usd(r.tvl_usd), 'DefiLlama record', 1],
      ['x mcap/TVL ratio', f.ratio.toFixed(3), f.ratio_source, f.ratio / 2],
      ['x momentum', f.momentum.toFixed(3), kept('momentum', '7d TVL change ' + pct(r.change_7d)), f.momentum / 1.3],
      ['x runway', f.runway.toFixed(3), kept('runway', (f.age_days == null ? 'no listing day: neutral ' : f.age_days + ' days tracked with no token recorded') + ' (' + f.window + ')'), f.runway / 1.2],
      ['x breadth', f.breadth.toFixed(3), kept('breadth', r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's')), f.breadth / 1.25],
      ['x parent', f.discount.toFixed(3), r.parent ? 'name matches ' + r.parent + ', whose token trades: discount ' + D.model.parent_discount : 'no protocol with a traded token shares its first name word', f.discount],
      ['= base value', usd(r.implied_value_usd), 'rank ' + r.rank + ' of ' + D.rows.length + '; #' + r.peer.rank + ' of ' + r.peer.of + ' ' + (r.category || 'uncategorised') + ' on the board',r.implied_value_usd / D.rows[0].implied_value_usd]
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
  // Per-term ablation: each record term has to lower the held-out error to stay in the model.
  function ablationTable() {
    var A = D.ablation, full = A.rows[4].err;
    var verdict = function (t) { return A.verdict.filter(function (v) { return v.term === t; })[0]; };
    var rows = A.rows.map(function (x, i) {
      var t = /^\+ (\w+)$/.exec(x.label) || /minus (\w+)$/.exec(x.label), v = t && verdict(t[1]);
      var tag = i === A.rows.length - 1 ? '<span class="badge b-prime">used</span>' : v && i > 4 ? (v.kept ? '<span class="badge b-prime">kept</span>' : '<span class="badge b-off">not kept</span>') : '';
      return '<tr' + (i === 5 || i === A.rows.length - 1 ? ' class="sep"' : '') + '><td>' + esc(x.label) + tag + '</td><td class="num">' + x.err.toFixed(3) + '</td><td class="num">' + x.rho.toFixed(3) + '</td></tr>';
    }).join('');
    return '<h3>Ablation: which terms earn their place</h3><table class="abl"><thead><tr><th>Held-out predictor</th><th class="num">Error</th><th class="num">Spearman</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<p class="note">Rule (' + esc(D.model.keep_rule) + '). With all four terms the error is ' + full.toFixed(3) + '; ' + A.verdict.map(function (v) {
        return 'without ' + v.term + ' ' + v.drop_err.toFixed(3) + ' (' + (v.kept ? 'kept' : 'not kept') + ')';
      }).join(', ') + '. Kept model ' + A.rows[A.rows.length - 1].err.toFixed(3) + ' vs naive ' + A.rows[0].err.toFixed(3) + '. A term switched off stays in the code with its factor fixed at 1. The terms were chosen on these same folds, so the kept model\'s error is optimistic; the weights were not tuned.</p>' +
      '<p class="recheck ' + (V.held_out_same ? 'ok' : 'bad') + '">page recompute ' + (V.held_out_same ? '✓' : '✗') + ' model.js ablation(): kept ' + V.ablation.kept.join(' + ') + (V.held_out_same ? ' = program output' : ' ≠ program output') + '</p>';
  }
  function heldOutCard() {
    var H = D.held_out, P = V.held_out;
    var row = function (name, e, rho) { return '<tr><td>' + name + '</td><td class="num">' + e.toFixed(3) + '</td><td class="num">' + rho.toFixed(3) + '</td></tr>'; };
    var ks = D.held_out_k.map(function (x) { return '<span class="chip' + (x.k === D.model.shrink_k ? ' on' : '') + '">k=' + x.k + ' <b>' + x.model_err.toFixed(3) + '</b></span>'; }).join('');
    return '<div class="card"><h2>Held-out validation (heldOut)</h2><p class="note">The ' + H.n + ' priced protocols, sorted by slug, split even/odd into two folds (' + H.fold_n.join(' + ') + '). Each fold\'s market caps are hidden, the calibration is rebuilt from the other fold, and the hidden ones are predicted with the full model. Naive baseline: TVL x the training fold\'s global median mcap/TVL.</p>' +
      '<table><thead><tr><th>Predictor</th><th class="num">Error</th><th class="num">Spearman</th></tr></thead><tbody>' +
      row('Model', H.model_err, H.model_rho) + row('Naive', H.naive_err, H.naive_rho) + '</tbody></table>' +
      '<p class="note">Error = median |log10(pred / mcap)| over the ' + H.n + ' hidden market caps. Spearman = rank correlation of prediction and market cap.</p>' +
      '<p class="note">Lower error is better: ' + H.model_err.toFixed(3) + ' means a typical prediction is off by a factor of ' + Math.pow(10, H.model_err).toFixed(1) + ' (naive ' + Math.pow(10, H.naive_err).toFixed(1) + '). ' + (H.model_err < H.naive_err ? 'The model beats the baseline, by a modest margin' : 'The model does NOT beat the baseline on this snapshot') + '; market caps stay noisy at this scale.</p>' +
      ablationTable() +
      '<p class="note">Same check at other shrinkage strengths (k=' + D.model.shrink_k + ' was set before this check and is kept):</p><div class="chips">' + ks + '</div>' +
      '<p class="recheck ' + (V.held_out_same ? 'ok' : 'bad') + '">page recompute ' + (V.held_out_same ? '✓' : '✗') + ' model.js heldOut(): model ' + P.model_err.toFixed(3) + ' vs naive ' + P.naive_err.toFixed(3) + (V.held_out_same ? ' = program output' : ' ≠ program output') + '</p></div>';
  }
  function renderModel() {
    var M = D.model, C = D.calibration;
    var on = function (t) { return D.ablation.kept.indexOf(t) >= 0; };
    var TERMS_TXT = [
      ['momentum', '(1 + ' + M.momentum_weight + ' x clamp(change_7d, ' + M.momentum_floor + ', ' + M.momentum_cap + ')/100)'],
      ['runway', 'runway(age)'],
      ['breadth', '(1 + ' + M.breadth_step + ' x min(chains-1, ' + M.breadth_max_extra_chains + '))']
    ];
    var fams = Object.keys(C.family).map(function (k) {
      var x = C.family[k];
      return '<tr><td>' + k + '</td><td class="num">' + x.n + '</td><td class="num">' + x.ratio.toFixed(3) + '</td><td class="num">x' + x.low_k.toFixed(2) + ' / x' + x.high_k.toFixed(2) + '</td></tr>';
    }).join('');
    var cats = Object.keys(C.category).filter(function (k) { return D.rows.some(function (r) { return (r.category || 'Uncategorised') === k; }); }).map(function (k) {
      var x = C.category[k];
      return '<tr><td>' + esc(k) + '</td><td class="num">' + x.n + '</td><td class="num">' + (x.raw == null ? '-' : x.raw.toFixed(3)) + '</td><td class="num">' + x.ratio.toFixed(3) + '</td></tr>';
    }).join('');
    var gas = Object.keys(D.gas_usd).sort(function (a, b) { return D.gas_usd[a] - D.gas_usd[b]; }).map(function (k) { return '<span class="chip">' + esc(k) + ' <b>' + usd(D.gas_usd[k]) + '</b></span>'; }).join('');
    $('view').innerHTML = '<div class="cards">' +
      '<div class="card"><h2>Implied value (scoreProtocol)</h2><div class="formula">base = TVL x ' + (on('category') ? 'ratio[category]' : 'global ratio') + TERMS_TXT.filter(function (t) { return on(t[0]); }).map(function (t) { return '<br>&nbsp; x ' + t[1]; }).join('') + '<br>&nbsp; x ' + M.parent_discount + ' if a parent token trades<br>low/high = base x family quartile spread</div>' +
      '<p class="note">Kept terms: ' + D.ablation.kept.join(' + ') + '. Tested and switched off by the ablation (factor fixed at 1): ' + (TERMS_TXT.filter(function (t) { return !on(t[0]); }).map(function (t) { return t[0] + ' ' + t[1]; }).join('; ') || 'none') + '.</p>' +
      '<p class="note">runway: ' + M.runway_start + ' at listing rising to ' + M.runway_peak + ' at ' + M.runway_peak_days + ' days; after ' + M.runway_fade_after_days + ' days it fades ' + M.runway_fade_per_year + ' a year to ' + M.runway_floor + '. No listing day: ' + M.runway_unknown + '. Every row is scored by the same function; no protocol name is special-cased.</p>' +
      '</div><div class="card"><h2>Farm verdict (farmVerdict)</h2><div class="formula">drop = base x ' + D.verdict_rules.airdrop_share + ' x deposit / TVL<br>cost = gas + deposit x ' + D.verdict_rules.tbill_rate + ' x weeks/52<br>net/h = (drop - cost) / (minutes/60)</div>' +
      '<p class="note">Deposit = the plan\'s minimum capital. ' + D.verdict_rules.airdrop_share * 100 + '% of the token to depositors pro rata to TVL and a ' + D.verdict_rules.tbill_rate * 100 + '%/yr T-bill alternative are assumptions. Hands-on minutes = the minutes on every plan step, including ' + D.verdict_rules.check_minutes_per_week + ' min a week of checks. FARM: net at or above $' + D.verdict_rules.farm_per_hour + '/h; MARGINAL: net above 0 but below that; SKIP: net 0 or less.</p>' +
      '<div class="chips">' + ['FARM', 'MARGINAL', 'SKIP'].map(function (l) { return '<span class="chip">' + l + ' <b>' + D.rows.filter(function (r) { return r.verdict.label === l; }).length + '</b></span>'; }).join('') + '</div></div>' +
      '<div class="card"><h2>Calibration (calibrateRatios)</h2><p class="note">Median mcap/TVL of the ' + C.global_n + ' protocols in this snapshot that trade a token (global ' + C.global.toFixed(3) + '), pooled in log space: category toward family (k=' + M.shrink_k + '), family toward global, clamped ' + M.ratio_min + ' to ' + M.ratio_max + '.</p>' +
      '<table><thead><tr><th>Family</th><th class="num">Priced</th><th class="num">Ratio</th><th class="num">Low / high</th></tr></thead><tbody>' + fams + '</tbody></table></div>' +
      heldOutCard() +
      '<div class="card"><h2>Category ratios on the board</h2><table><thead><tr><th>Category</th><th class="num">Priced</th><th class="num">Raw median</th><th class="num">Used</th></tr></thead><tbody>' + cats + '</tbody></table></div>' +
      '<div class="card"><h2>Farm plan costs (farmPlan)</h2><p class="note">Farm chain = cheapest of the first three listed chains. Transactions = 3 setup + monthly cadence x weeks. Min capital keeps gas under 5% of the position. Weeks: early 12, prime 8, long-runway 6.</p><div class="chips">' + gas + '</div></div>' +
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
