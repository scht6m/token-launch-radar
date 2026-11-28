// The value model, in the page. A line-for-line port of lib/model.ts (calibrateRatios, the three record
// factors and scoreProtocol). The page recomputes every board row from the raw snapshot fields in
// data.js (TVL, 7d change, listing day, chains, category, and the priced protocols' market caps) and
// checks the result against the program's board.json numbers: same operations in the same order, so
// equal means equal to the dollar, not "close".
(function () {
  'use strict';
  var M = {
    version: 'tlr-2',
    keep_rule: 'backward elimination on held-out error: drop the term whose removal lowers it most, repeat until none does',
    parent_discount: 0.5, shrink_k: 4, ratio_min: 0.02, ratio_max: 1.5,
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

  var TERMS = ['category', 'momentum', 'runway', 'breadth'];
  // valueOf: TVL x ratio x the terms switched on x a parent discount, rounded to whole dollars.
  function valueOf(p, asOf, cal, terms, pd) {
    var on = function (t) { return terms.indexOf(t) >= 0; };
    var ratio = on('category') ? cal.category[catOf(p)].ratio : cal.global;
    var mo = on('momentum') ? momentum(p.change_7d) : 1;
    var ru = on('runway') ? runway(ageDays(asOf, p.listed_at)) : 1;
    var br = on('breadth') ? breadth(p.chains.length) : 1;
    return Math.max(1, Math.round(p.tvl_usd * ratio * mo * ru * br * pd));
  }
  // impliedOf = scoreProtocol: valueOf with the kept terms and the parent discount, plus the band.
  function impliedOf(p, asOf, cal, terms, parent) {
    var fam = cal.family[familyOf(p.category)];
    var base = valueOf(p, asOf, cal, terms, parent === null ? 1 : M.parent_discount);
    return { base: base, low: Math.max(1, Math.round(base * fam.low_k)), high: Math.max(1, Math.round(base * fam.high_k)) };
  }
  // parentOf: same first name word (3+ letters) as a protocol whose record has a ticker or market cap.
  function firstWord(n) { return (n.split(/[\s-]+/)[0] || '').toLowerCase(); }
  function parentOf(p, tokened) {
    var w = firstWord(p.name), best = null;
    if (w.length < 3) return null;
    tokened.forEach(function (q) {
      if (q.slug === p.slug || (q.symbol === null && q.mcap_usd === null) || firstWord(q.name) !== w) return;
      var qm = q.mcap_usd === null ? -1 : q.mcap_usd, bm = best === null ? -2 : (best.mcap_usd === null ? -1 : best.mcap_usd);
      if (qm > bm || (qm === bm && best !== null && q.slug < best.slug)) best = q;
    });
    return best;
  }

  // The raw protocol records the page holds: board rows (no market cap) and the priced protocols.
  function rawProtocols(D) {
    var pick = function (x, mcap) { return { slug: x.slug, name: x.name, category: x.category, chains: x.chains, tvl_usd: x.tvl_usd, change_7d: x.change_7d, listed_at: x.listed_at, mcap_usd: mcap }; };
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
  function heldOutRun(ps, asOf, terms) {
    var priced = ps.filter(function (p) { return p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0; }).map(function (p) { return p.slug; }).sort();
    var fold = {}, truth = [], pred = [], foldN = [0, 0];
    priced.forEach(function (s, i) { fold[s] = i % 2; });
    [0, 1].forEach(function (f) {
      var cal = calibrate(ps.map(function (p) { return fold[p.slug] === f ? Object.assign({}, p, { mcap_usd: null }) : p; }));
      ps.forEach(function (p) {
        if (fold[p.slug] !== f) return;
        foldN[f]++;
        truth.push(p.mcap_usd);
        pred.push(valueOf(p, asOf, cal, terms, 1));
      });
    });
    return { err: median(pred.map(function (x, i) { return Math.abs(Math.log10(x / truth[i])); })), rho: spearman(pred, truth), n: truth.length, fold_n: foldN };
  }

  // ablation: cumulative path, each term dropped from all four, then backward elimination.
  function ablation(ps, asOf) {
    var memo = {};
    var run = function (terms) { var key = terms.join(' '); if (!(key in memo)) memo[key] = heldOutRun(ps, asOf, terms); return memo[key]; };
    var row = function (label, terms) { return { label: label, terms: terms.join(' + ') || 'none', err: r3(run(terms).err), rho: r3(run(terms).rho) }; };
    var without = function (xs, t) { return xs.filter(function (x) { return x !== t; }); };
    var rows = [row('naive: TVL x global ratio', [])], i;
    for (i = 1; i <= TERMS.length; i++) rows.push(row('+ ' + TERMS[i - 1], TERMS.slice(0, i)));
    TERMS.forEach(function (t) { rows.push(row('all four minus ' + t, without(TERMS, t))); });
    var kept = TERMS.slice();
    for (;;) {
      var best = null;
      kept.forEach(function (t) {
        var w = without(kept, t);
        if (run(w).err < (best === null ? run(kept).err : run(best).err)) best = w;
      });
      if (best === null) break;
      kept = best;
    }
    rows.push(row('kept model', kept));
    var verdict = TERMS.map(function (t) { return { term: t, kept: kept.indexOf(t) >= 0, drop_err: r3(run(without(TERMS, t)).err) }; });
    return { rows: rows, kept: kept, verdict: verdict };
  }

  function heldOut(ps, asOf, terms) {
    var m = heldOutRun(ps, asOf, terms), n = heldOutRun(ps, asOf, []);
    return { folds: 2, n: m.n, model_err: r3(m.err), naive_err: r3(n.err), model_rho: r3(m.rho), naive_rho: r3(n.rho), fold_n: m.fold_n };
  }

  // farmPlan's numbers and farmVerdict: chain, weeks, transactions, minimum capital, minutes, verdict.
  function window_(age) { return age === null ? 'unknown' : age < 180 ? 'early' : age < 540 ? 'prime' : 'long-runway'; }
  function cents(x) { return Math.round(x * 100) / 100; }
  function farmOf(D, r, base) {
    var g = function (c) { return c in D.gas_usd ? D.gas_usd[c] : D.default_gas_usd; };
    var primary = r.chains[0] || 'Ethereum', best = primary;
    r.chains.slice(0, 3).forEach(function (c) { if (g(c) < g(best)) best = c; });
    var plan = D.plan_minimums[familyOf(r.category)], t = plan.minutes, VR = D.verdict_rules;
    var win = window_(ageDays(D.as_of, r.listed_at));
    var weeks = win === 'early' ? 12 : win === 'prime' ? 8 : 6;
    var txTotal = 3 + Math.ceil(plan.tx_per_month * weeks / 4.33), gasTotal = txTotal * g(best);
    var deposit = Math.max(plan.min_usd, Math.ceil(gasTotal * 20 / 50) * 50);
    var minutes = t.fund + t.verify + t.open + t.repeat * Math.ceil(plan.tx_per_month * weeks / 4.33) + VR.check_minutes_per_week * weeks + VR.exit_minutes;
    var drop = r.tvl_usd > 0 ? cents(base * VR.airdrop_share * deposit / r.tvl_usd) : 0;
    var gas = cents(gasTotal), opp = cents(deposit * VR.tbill_rate * weeks / 52), cost = cents(gas + opp), net = cents(drop - cost);
    var perHour = cents(net / (minutes / 60));
    var perDollar = (r.tvl_usd > 0 ? base * VR.airdrop_share / r.tvl_usd : 0) - VR.tbill_rate * weeks / 52;
    return {
      label: perHour >= VR.farm_per_hour ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP', deposit: deposit, drop: drop, gas: gas, opportunity: opp, cost: cost, net: net,
      minutes: minutes, per_hour: perHour, farm_at_deposit: perDollar > 0 ? Math.ceil((VR.farm_per_hour * minutes / 60 + gasTotal) / perDollar / 100) * 100 : null
    };
  }

  /** Recompute ablation, term choice, parent matches and every row; equal means equal to the dollar. */
  function verify(D) {
    var ps = rawProtocols(D), cal = calibrate(ps), bad = [], bySlug = {};
    var abl = ablation(ps, D.as_of), tokened = D.live.concat(D.tickers);
    D.rows.forEach(function (r) {
      var par = parentOf(r, tokened);
      var v = impliedOf(r, D.as_of, cal, abl.kept, par);
      v.parent = par === null ? null : par.name;
      v.verdict = farmOf(D, r, v.base);
      bySlug[r.slug] = v;
      if (v.base !== r.implied_value_usd || v.low !== r.implied_low_usd || v.high !== r.implied_high_usd || v.parent !== r.parent ||
        JSON.stringify(v.verdict) !== JSON.stringify(r.verdict)) bad.push(r.slug);
    });
    var consts = Object.keys(M).every(function (k) { return M[k] === D.model[k]; });
    var ho = heldOut(ps, D.as_of, abl.kept);
    var hoSame = JSON.stringify(ho) === JSON.stringify(D.held_out) && JSON.stringify(abl) === JSON.stringify(D.ablation);
    return { n: D.rows.length, ok: D.rows.length - bad.length, bad: bad, consts: consts, bySlug: bySlug, cal: cal, held_out: ho, ablation: abl, held_out_same: hoSame };
  }

  window.RadarModel = { M: M, familyOf: familyOf, calibrate: calibrate, impliedOf: impliedOf, parentOf: parentOf, rawProtocols: rawProtocols, heldOut: heldOut, ablation: ablation, verify: verify };
})();
