// The value model, in the page. v3: port of lib/model.ts's prediction path (predictSize +
// predictOdds + scoreProtocol). The training itself runs once in main.ts and arrives through
// data.js as size_curve.beta/cat_offset and odds_model.beta/cat_offset; the page applies the
// same formulas to every board row and compares byte-equal to board.json.
(function () {
  'use strict';

  var M_DEFAULTS = {
    version: 'tlr-3',
    parent_discount: 0.5,
    change_clip_lo_pct: -90,
    change_clip_hi_pct: 500,
    age_offset_days: 30,
    tvl_tier_edges_usd: [50000000, 250000000, 1000000000],
    user_share: 0.1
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
  function catOf(p) { return p.category == null ? 'Uncategorised' : p.category; }
  function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }

  function tvlTier(tvl, edges) {
    var t = 0;
    for (var i = 0; i < edges.length; i++) if (tvl >= edges[i]) t++;
    return t;
  }

  function ageDays(asOf, listed) {
    if (listed == null) return null;
    var d = (Date.parse(asOf + 'T00:00:00Z') - Date.parse(listed + 'T00:00:00Z')) / 86400000;
    return isFinite(d) ? Math.max(0, Math.round(d)) : null;
  }

  function ageFilled(p, asOf, af, edges) {
    var a = ageDays(asOf, p.listed_at);
    if (a !== null) return a;
    var k = familyOf(p.category) + '|' + tvlTier(p.tvl_usd, edges);
    return af.by_cluster[k] != null ? af.by_cluster[k] : af.global;
  }

  function clipChange(ch) {
    if (ch == null) return 0;
    return clamp(ch / 100, -0.9, 5.0);
  }

  // Build the feature vector for size: [intercept, log10(tvl), change_clip, log10(age+30)].
  // The curve's beta array holds all four coefficients; features dropped during training arrive as 0,
  // so the dot product stays correct no matter which features were kept.
  function sizeFeatures(p, asOf, af, M) {
    return [
      1,
      Math.log10(Math.max(1, p.tvl_usd)),
      clipChange(p.change_7d),
      Math.log10(ageFilled(p, asOf, af, M.tvl_tier_edges_usd) + M.age_offset_days)
    ];
  }

  function predictSize(p, asOf, af, curve, M) {
    var x = sizeFeatures(p, asOf, af, M);
    var b = curve.beta;
    var log = b[0] * x[0] + b[1] * x[1] + b[2] * x[2] + b[3] * x[3];
    var c = catOf(p);
    if (curve.cat_offset[c] != null) log += curve.cat_offset[c];
    return {
      log_mcap: log,
      med: Math.pow(10, log),
      low: Math.pow(10, log + curve.residual_q.p25),
      high: Math.pow(10, log + curve.residual_q.p75)
    };
  }

  // Odds feature vector; order must match main.ts: [intercept, log10(tvl), change_clip,
  // log10(age+30), log10(chains+1)]. Dropped features arrive as beta=0.
  function oddsFeatures(p, asOf, af, M) {
    return [
      1,
      Math.log10(Math.max(1, p.tvl_usd)),
      clipChange(p.change_7d),
      Math.log10(ageFilled(p, asOf, af, M.tvl_tier_edges_usd) + M.age_offset_days),
      Math.log10(p.chains.length + 1)
    ];
  }

  function sigmoid(x) { return 1 / (1 + Math.exp(-clamp(x, -30, 30))); }

  function predictOdds(p, asOf, af, odds, M) {
    // beta layout matches the features actually trained; included[] tells which columns are present.
    var inc = odds.included, x = oddsFeatures(p, asOf, af, M), eta = odds.beta[0];
    var j = 1;
    if (inc.indexOf('tvl') >= 0) { eta += odds.beta[j] * x[1]; j++; }
    if (inc.indexOf('change') >= 0) { eta += odds.beta[j] * x[2]; j++; }
    if (inc.indexOf('age') >= 0) { eta += odds.beta[j] * x[3]; j++; }
    if (inc.indexOf('chains') >= 0) { eta += odds.beta[j] * x[4]; j++; }
    var c = catOf(p);
    if (odds.cat_offset[c] != null) eta += odds.cat_offset[c];
    return sigmoid(eta);
  }

  function scoreOf(p, asOf, af, size, odds, parent, M) {
    var o = predictOdds(p, asOf, af, odds, M);
    var s = predictSize(p, asOf, af, size, M);
    var d = parent === null ? 1 : M.parent_discount;
    return {
      odds: Math.round(o * 10000) / 10000,
      fitted_mcap_med: Math.round(s.med),
      fitted_mcap_low: Math.round(s.low),
      fitted_mcap_high: Math.round(s.high),
      base: Math.max(1, Math.round(o * s.med * d)),
      low: Math.max(1, Math.round(o * s.low * d)),
      high: Math.max(1, Math.round(o * s.high * d)),
      parent_name: parent === null ? null : parent.name,
      discount: d
    };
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

  // farmPlan verdict port (unchanged shape).
  function cents(x) { return Math.round(x * 100) / 100; }
  function window_(age) { return age === null ? 'unknown' : age < 180 ? 'early' : age < 540 ? 'prime' : 'long-runway'; }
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
      label: perHour >= VR.farm_per_hour ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP',
      deposit: deposit, drop: drop, gas: gas, opportunity: opp, cost: cost, net: net,
      minutes: minutes, per_hour: perHour,
      farm_at_deposit: perDollar > 0 ? Math.ceil((VR.farm_per_hour * minutes / 60 + gasTotal) / perDollar / 100) * 100 : null
    };
  }

  // Raw protocol records that let parentOf re-match from names (board rows + live + tickers).
  function rawTokened(D) {
    var out = D.live.slice().map(function (l) {
      return { slug: l.slug, name: l.name, symbol: l.symbol, mcap_usd: l.mcap_usd };
    });
    D.tickers.forEach(function (t) {
      out.push({ slug: t.slug, name: t.name, symbol: t.symbol, mcap_usd: t.mcap_usd });
    });
    return out;
  }

  /** Recompute parent matches, odds, size and the verdict for every row; equal means equal to the dollar. */
  function verify(D) {
    var M = {};
    Object.keys(M_DEFAULTS).forEach(function (k) { M[k] = D.model[k] != null ? D.model[k] : M_DEFAULTS[k]; });
    var af = D.age_fallback, size = D.size_curve, odds = D.odds_model;
    var tokened = rawTokened(D), bad = [], bySlug = {};
    D.rows.forEach(function (r) {
      var par = parentOf(r, tokened);
      var sc = scoreOf(r, D.as_of, af, size, odds, par, M);
      sc.verdict = farmOf(D, r, sc.base);
      bySlug[r.slug] = sc;
      var ok = sc.base === r.implied_value_usd && sc.low === r.implied_low_usd && sc.high === r.implied_high_usd &&
        sc.parent_name === r.parent && sc.odds === r.odds &&
        sc.fitted_mcap_med === r.fitted_mcap_med && sc.fitted_mcap_low === r.fitted_mcap_low && sc.fitted_mcap_high === r.fitted_mcap_high &&
        JSON.stringify(sc.verdict) === JSON.stringify(r.verdict);
      if (!ok) bad.push(r.slug);
    });
    var consts = Object.keys(M_DEFAULTS).every(function (k) { return M_DEFAULTS[k] === M[k] || JSON.stringify(M_DEFAULTS[k]) === JSON.stringify(M[k]); });
    return { n: D.rows.length, ok: D.rows.length - bad.length, bad: bad, consts: consts, bySlug: bySlug };
  }

  window.RadarModel = {
    familyOf: familyOf,
    predictSize: predictSize,
    predictOdds: predictOdds,
    scoreOf: scoreOf,
    parentOf: parentOf,
    farmOf: farmOf,
    verify: verify,
    defaults: M_DEFAULTS
  };
})();
