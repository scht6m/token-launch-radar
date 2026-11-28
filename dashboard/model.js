// The value model, in the page. A line-for-line port of lib/model.ts (calibrateRatios, the three record
// factors and scoreProtocol). The page recomputes every board row from the raw snapshot fields in
// data.js (TVL, 7d change, listing day, chains, category, and the priced protocols' market caps) and
// checks the result against the program's board.json numbers: same operations in the same order, so
// equal means equal to the dollar, not "close".
(function () {
  'use strict';
  var M = {
    version: 'tlr-1', shrink_k: 4, ratio_min: 0.02, ratio_max: 1.5,
    momentum_weight: 0.6, momentum_floor: -30, momentum_cap: 40,
    runway_start: 0.7, runway_peak: 1.15, runway_peak_days: 365, runway_fade_after_days: 730,
    runway_fade_per_year: 0.1, runway_floor: 0.85, runway_unknown: 0.9,
    breadth_step: 0.035, breadth_max_extra_chains: 6, user_share: 0.1
  };
  var FAMILIES = ['lending', 'vault', 'trading', 'rwa', 'restake', 'infra'];
  var FAMILY_OF = Object.create(null);
  [
    ['lending', 'Lending|Uncollateralized Lending|CDP|CDP Manager|Collateral Markets|Collateral Management|Dual-Token Stablecoin|Algo-Stables|Stablecoin Issuer|Reserve Currency'],
    ['vault', 'Risk Curators|Onchain Capital Allocator|Yield|Yield Aggregator|Basis Trading|Leveraged Farming|Liquidity Manager|Options Vault|Stablecoin Wrapper|Farm|Indexes|Governance Incentives'],
    ['trading', 'Dexs|Derivatives|Interest Rate Derivatives|Options|Prediction Market|OTC Marketplace|NFT Marketplace|Launchpad|Synthetics'],
    ['rwa', 'RWA|CeDeFi|Crypto Card Issuer|Payments|Insurance'],
    ['restake', 'Restaking|Staking Pool|Anchor BTC|Decentralized BTC|Liquid Staking|Liquid Restaking|Restaked BTC']
  ].forEach(function (f) { f[1].split('|').forEach(function (c) { FAMILY_OF[c] = f[0]; }); });

  function familyOf(cat) { return (cat !== null && FAMILY_OF[cat]) || 'infra'; }
  function sorted(xs) { return xs.slice().sort(function (x, y) { return x - y; }); }
  function median(xs) { var a = sorted(xs), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; }
  function quantile(xs, q) {
    var a = sorted(xs), pos = (a.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return a[lo] + (a[hi] - a[lo]) * (pos - lo);
  }
  function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }
  function catOf(p) { return p.category == null ? 'Uncategorised' : p.category; }

  // calibrateRatios: median mcap/TVL in log space, category -> family -> global, each shrunk with k.
  function calibrate(ps) {
    var priced = ps.filter(function (p) { return p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0; });
    var logs = function (xs) { return xs.map(function (p) { return Math.log(p.mcap_usd / p.tvl_usd); }); };
    var allLogs = logs(priced), gLog = median(allLogs), k = M.shrink_k, family = {}, category = {};
    FAMILIES.forEach(function (f) {
      var ls = logs(priced.filter(function (p) { return familyOf(p.category) === f; }));
      var fLog = ls.length ? (ls.length * median(ls) + k * gLog) / (ls.length + k) : gLog;
      var spread = ls.length >= 4 ? ls : allLogs, mid = median(spread);
      family[f] = {
        ratio: clamp(Math.exp(fLog), M.ratio_min, M.ratio_max), n: ls.length,
        low_k: clamp(Math.exp(quantile(spread, 0.25) - mid), 0.35, 0.85),
        high_k: clamp(Math.exp(quantile(spread, 0.75) - mid), 1.2, 3)
      };
    });
    var cats = {};
    ps.forEach(function (p) { cats[catOf(p)] = 1; });
    Object.keys(cats).sort().forEach(function (c) {
      var ls = logs(priced.filter(function (p) { return catOf(p) === c; }));
      var fLog = Math.log(family[familyOf(c === 'Uncategorised' ? null : c)].ratio);
      var cLog = ls.length ? (ls.length * median(ls) + k * fLog) / (ls.length + k) : fLog;
      category[c] = { ratio: clamp(Math.exp(cLog), M.ratio_min, M.ratio_max), n: ls.length };
    });
    return { global: Math.exp(gLog), global_n: priced.length, family: family, category: category };
  }

  function ageDays(asOf, listed) {
    if (listed === null) return null;
    var d = (Date.parse(asOf + 'T00:00:00Z') - Date.parse(listed + 'T00:00:00Z')) / 86400000;
    return isFinite(d) ? Math.max(0, Math.round(d)) : null;
  }
  function momentum(ch) { return ch === null ? 1 : 1 + (M.momentum_weight * clamp(ch, M.momentum_floor, M.momentum_cap)) / 100; }
  function runway(age) {
    if (age === null) return M.runway_unknown;
    var ramp = M.runway_start + (M.runway_peak - M.runway_start) * Math.min(age, M.runway_peak_days) / M.runway_peak_days;
    var fade = Math.max(0, age - M.runway_fade_after_days) / 365 * M.runway_fade_per_year;
    return Math.max(age > M.runway_fade_after_days ? M.runway_floor : 0, ramp - fade);
  }
  function breadth(n) { return 1 + M.breadth_step * Math.min(Math.max(n - 1, 0), M.breadth_max_extra_chains); }

  // impliedOf = scoreProtocol: TVL x ratio x momentum x runway x breadth, rounded to whole dollars.
  function impliedOf(p, asOf, cal) {
    var cat = cal.category[catOf(p)], fam = cal.family[familyOf(p.category)];
    var age = ageDays(asOf, p.listed_at);
    var base = Math.max(1, Math.round(p.tvl_usd * cat.ratio * momentum(p.change_7d) * runway(age) * breadth(p.chains.length)));
    return { base: base, low: Math.max(1, Math.round(base * fam.low_k)), high: Math.max(1, Math.round(base * fam.high_k)), ratio: cat.ratio };
  }

  // The raw protocol records the page holds: board rows (no market cap) and the priced protocols.
  function rawProtocols(D) {
    var pick = function (x, mcap) { return { slug: x.slug, category: x.category, chains: x.chains, tvl_usd: x.tvl_usd, change_7d: x.change_7d, listed_at: x.listed_at, mcap_usd: mcap }; };
    return D.rows.map(function (r) { return pick(r, null); }).concat(D.live.map(function (l) { return pick(l, l.mcap_usd); }));
  }

  function ranks(xs) {
    var idx = xs.map(function (_, i) { return i; }).sort(function (a, b) { return xs[a] - xs[b] || a - b; }), r = [];
    for (var i = 0; i < idx.length;) {
      var j = i;
      while (j + 1 < idx.length && xs[idx[j + 1]] === xs[idx[i]]) j++;
      for (var t = i; t <= j; t++) r[idx[t]] = (i + j) / 2 + 1;
      i = j + 1;
    }
    return r;
  }
  function spearman(xs, ys) {
    var a = ranks(xs), b = ranks(ys), n = a.length, ma = 0, mb = 0, num = 0, da = 0, db = 0, i;
    for (i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    for (i = 0; i < n; i++) { num += (a[i] - ma) * (b[i] - mb); da += Math.pow(a[i] - ma, 2); db += Math.pow(b[i] - mb, 2); }
    return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
  }
  function r3(x) { return Math.round(x * 1000) / 1000; }

  // heldOut: priced protocols sorted by slug split even/odd; hide one fold's market caps, calibrate on
  // the other, predict the hidden ones. Model = impliedOf base; naive = TVL x training global ratio.
  function heldOut(D) {
    var ps = rawProtocols(D);
    var priced = ps.filter(function (p) { return p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0; }).map(function (p) { return p.slug; }).sort();
    var fold = {}, truth = [], model = [], naive = [], foldN = [0, 0];
    priced.forEach(function (s, i) { fold[s] = i % 2; });
    [0, 1].forEach(function (f) {
      var cal = calibrate(ps.map(function (p) { return fold[p.slug] === f ? Object.assign({}, p, { mcap_usd: null }) : p; }));
      ps.forEach(function (p) {
        if (fold[p.slug] !== f) return;
        foldN[f]++;
        truth.push(p.mcap_usd);
        model.push(impliedOf(p, D.as_of, cal).base);
        naive.push(Math.max(1, Math.round(p.tvl_usd * cal.global)));
      });
    });
    var err = function (pred) { return median(pred.map(function (x, i) { return Math.abs(Math.log10(x / truth[i])); })); };
    return { folds: 2, n: truth.length, model_err: r3(err(model)), naive_err: r3(err(naive)), model_rho: r3(spearman(model, truth)), naive_rho: r3(spearman(naive, truth)), fold_n: foldN };
  }

  /** Recompute every row; a row matches when base, low and high equal board.json exactly. */
  function verify(D) {
    var ps = rawProtocols(D), cal = calibrate(ps), bad = [], bySlug = {};
    D.rows.forEach(function (r) {
      var v = impliedOf(r, D.as_of, cal);
      bySlug[r.slug] = v;
      if (v.base !== r.implied_value_usd || v.low !== r.implied_low_usd || v.high !== r.implied_high_usd) bad.push(r.slug);
    });
    var consts = Object.keys(M).every(function (k) { return M[k] === D.model[k]; });
    var ho = heldOut(D);
    var hoSame = JSON.stringify(ho) === JSON.stringify(D.held_out);
    return { n: D.rows.length, ok: D.rows.length - bad.length, bad: bad, consts: consts, bySlug: bySlug, cal: cal, held_out: ho, held_out_same: hoSame };
  }

  window.RadarModel = { M: M, familyOf: familyOf, calibrate: calibrate, impliedOf: impliedOf, rawProtocols: rawProtocols, heldOut: heldOut, verify: verify };
})();
