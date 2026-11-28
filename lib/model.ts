// Value model for the token launch radar.
//
// Every number here comes from the snapshot itself. Nothing is keyed on a protocol's name.
//
//   1. calibrateRatios()  learns what the market pays per dollar of TVL, from the snapshot's own
//      protocols that DO trade a token (mcap_usd present): the median mcap/TVL per category, shrunk
//      toward its family median, which is shrunk toward the median of all priced protocols.
//   2. scoreProtocol()    applies that ratio to a pre-token protocol's TVL, then three record factors:
//        momentum  = 1 + 0.6 x clamp(change_7d, -30, +40) / 100
//        runway    = how long it has run with no token recorded (listed_at to as_of)
//        breadth   = 1 + 0.035 x min(chains - 1, 6)
//      implied_base = tvl x ratio x momentum x runway x breadth x parent discount, with a low/high
//      band from the family's interquartile mcap/TVL spread.
//   3. ablation()         keeps a record term only if it lowers the two-fold held-out error (backward
//      elimination); a term switched off contributes a factor of 1. parentOf() flags a protocol whose
//      name starts like one with a traded token; its base is multiplied by MODEL.parent_discount.
//
// The implied value is this entry's own claim of what a token would be worth if the record stayed as
// it is. It is not a prediction that a token will launch, and not financial advice.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

/** Category families: the farm plan and the ratio pooling both work on these. */
export type Family = 'lending' | 'vault' | 'trading' | 'rwa' | 'restake' | 'infra';

const FAMILY_OF: Record<string, Family> = {
  Lending: 'lending', 'Uncollateralized Lending': 'lending', CDP: 'lending', 'CDP Manager': 'lending',
  'Collateral Markets': 'lending', 'Collateral Management': 'lending', 'Dual-Token Stablecoin': 'lending',
  'Algo-Stables': 'lending', 'Stablecoin Issuer': 'lending', 'Reserve Currency': 'lending',
  'Risk Curators': 'vault', 'Onchain Capital Allocator': 'vault', Yield: 'vault', 'Yield Aggregator': 'vault',
  'Basis Trading': 'vault', 'Leveraged Farming': 'vault', 'Liquidity Manager': 'vault', 'Options Vault': 'vault',
  'Stablecoin Wrapper': 'vault', Farm: 'vault', Indexes: 'vault', 'Governance Incentives': 'vault',
  Dexs: 'trading', Derivatives: 'trading', 'Interest Rate Derivatives': 'trading', Options: 'trading',
  'Prediction Market': 'trading', 'OTC Marketplace': 'trading', 'NFT Marketplace': 'trading', Launchpad: 'trading',
  Synthetics: 'trading',
  RWA: 'rwa', CeDeFi: 'rwa', 'Crypto Card Issuer': 'rwa', Payments: 'rwa', Insurance: 'rwa',
  Restaking: 'restake', 'Staking Pool': 'restake', 'Anchor BTC': 'restake', 'Decentralized BTC': 'restake',
  'Liquid Staking': 'restake', 'Liquid Restaking': 'restake', 'Restaked BTC': 'restake',
};

export function familyOf(category: string | null): Family {
  return (category !== null && FAMILY_OF[category]) || 'infra';
}

/** Constants of the model, all shown on the dashboard's Model panel. */
export const MODEL = {
  version: 'tlr-2',
  keep_rule: 'backward elimination on held-out error: drop the term whose removal lowers it most, repeat until none does',
  parent_discount: 0.5, // a product of a protocol whose token already trades: value accrues to the parent token first
  shrink_k: 4,
  ratio_min: 0.02,
  ratio_max: 1.5, // caps a lone outlier (one priced Prediction Market trades at ~400x TVL)
  momentum_weight: 0.6,
  momentum_floor: -30,
  momentum_cap: 40,
  runway_start: 0.7,
  runway_peak: 1.15,
  runway_peak_days: 365,
  runway_fade_after_days: 730,
  runway_fade_per_year: 0.1,
  runway_floor: 0.85,
  runway_unknown: 0.9,
  breadth_step: 0.035,
  breadth_max_extra_chains: 6,
  user_share: 0.1,
};

const WRAPPER_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)/;

/** DefiLlama records no token for it: no CoinGecko id, no ticker and no market cap. */
export function recordsNoToken(p: Protocol): boolean {
  return p.gecko_id === null && p.symbol === null && p.mcap_usd === null;
}

/** Why a token-less protocol is set aside (a wrapper, exchange wallet or versioned copy), or null. */
export function setAsideReason(p: Protocol): string | null {
  if (p.category !== null && WRAPPER_CATEGORIES.has(p.category)) return `category ${p.category}: usually a product of a token that already trades`;
  if (VERSIONED.test(p.name)) return 'versioned name: a later version of an existing protocol';
  if (WRAPPED_WORD.test(p.name)) return 'name says wrapped/staked: a product of another token';
  if (EXCHANGE_PREFIX.test(p.name)) return 'starts with an exchange name: an exchange product';
  return null;
}

function median(xs: number[]): number {
  const a = [...xs].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2;
}

function quantile(xs: number[], q: number): number {
  const a = [...xs].sort((x, y) => x - y);
  const pos = (a.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return a[lo]! + (a[hi]! - a[lo]!) * (pos - lo);
}

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

export interface Calibration {
  global: number;
  global_n: number;
  family: Record<string, { ratio: number; n: number; low_k: number; high_k: number }>;
  category: Record<string, { ratio: number; n: number; raw: number | null }>;
}

/** Learn mcap/TVL per category from the protocols that trade a token, pooled in log space. */
export function calibrateRatios(protocols: Protocol[], k: number = MODEL.shrink_k): Calibration {
  const priced = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const logs = (ps: Protocol[]): number[] => ps.map((p) => Math.log(p.mcap_usd! / p.tvl_usd));
  const allLogs = logs(priced);
  const gLog = median(allLogs);
  const family: Calibration['family'] = {};
  for (const f of ['lending', 'vault', 'trading', 'rwa', 'restake', 'infra'] as Family[]) {
    const ls = logs(priced.filter((p) => familyOf(p.category) === f));
    const fLog = ls.length ? (ls.length * median(ls) + k * gLog) / (ls.length + k) : gLog;
    const spread = ls.length >= 4 ? ls : allLogs;
    const mid = median(spread);
    family[f] = {
      ratio: clamp(Math.exp(fLog), MODEL.ratio_min, MODEL.ratio_max),
      n: ls.length,
      low_k: clamp(Math.exp(quantile(spread, 0.25) - mid), 0.35, 0.85),
      high_k: clamp(Math.exp(quantile(spread, 0.75) - mid), 1.2, 3),
    };
  }
  const category: Calibration['category'] = {};
  const cats = new Set(protocols.map((p) => p.category ?? 'Uncategorised'));
  for (const c of [...cats].sort()) {
    const ls = logs(priced.filter((p) => (p.category ?? 'Uncategorised') === c));
    const fLog = Math.log(family[familyOf(c === 'Uncategorised' ? null : c)]!.ratio);
    const cLog = ls.length ? (ls.length * median(ls) + k * fLog) / (ls.length + k) : fLog;
    category[c] = { ratio: clamp(Math.exp(cLog), MODEL.ratio_min, MODEL.ratio_max), n: ls.length, raw: ls.length ? Math.exp(median(ls)) : null };
  }
  return { global: Math.exp(gLog), global_n: priced.length, family, category };
}

/** Whole days from listed_at to as_of, or null when DefiLlama reports no listing day. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const d = (Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${listedAt}T00:00:00Z`)) / 86_400_000;
  return Number.isFinite(d) ? Math.max(0, Math.round(d)) : null;
}

export function momentumFactor(change7d: number | null): number {
  if (change7d === null) return 1;
  return 1 + (MODEL.momentum_weight * clamp(change7d, MODEL.momentum_floor, MODEL.momentum_cap)) / 100;
}

/** Runway without a token: proven records earn more up to a year, very long token-less runs fade. */
export function runwayFactor(age: number | null): number {
  if (age === null) return MODEL.runway_unknown;
  const ramp = MODEL.runway_start + (MODEL.runway_peak - MODEL.runway_start) * Math.min(age, MODEL.runway_peak_days) / MODEL.runway_peak_days;
  const fade = Math.max(0, age - MODEL.runway_fade_after_days) / 365 * MODEL.runway_fade_per_year;
  return Math.max(age > MODEL.runway_fade_after_days ? MODEL.runway_floor : 0, ramp - fade);
}

export function breadthFactor(chains: number): number {
  return 1 + MODEL.breadth_step * Math.min(Math.max(chains - 1, 0), MODEL.breadth_max_extra_chains);
}

export function launchWindow(age: number | null): string {
  if (age === null) return 'unknown';
  if (age < 180) return 'early';
  if (age < 540) return 'prime';
  return 'long-runway';
}

/** Words in a name, lower case; the first one is how a product names its parent ("Manta CeDeFi"). */
const firstWord = (name: string): string => (name.split(/[\s-]+/)[0] ?? '').toLowerCase();

/**
 * The parent whose token already trades, for a protocol that records none: another protocol whose name
 * starts with the same word (3+ letters) and whose record carries a ticker or a market cap. Several
 * matches: the one with the largest market cap, then slug order. A name match only; it can be wrong.
 */
export function parentOf(p: Protocol, protocols: Protocol[]): Protocol | null {
  const w = firstWord(p.name);
  if (w.length < 3) return null;
  let best: Protocol | null = null;
  for (const q of protocols) {
    if (q.slug === p.slug || (q.symbol === null && q.mcap_usd === null) || firstWord(q.name) !== w) continue;
    const qm = q.mcap_usd ?? -1;
    const bm = best === null ? -2 : best.mcap_usd ?? -1;
    if (qm > bm || (qm === bm && best !== null && q.slug < best.slug)) best = q;
  }
  return best;
}

export type Term = 'category' | 'momentum' | 'runway' | 'breadth';
export const TERMS: Term[] = ['category', 'momentum', 'runway', 'breadth'];

/** TVL x ratio x the terms switched on x a parent discount, rounded to whole dollars. */
export function valueOf(p: Protocol, asOf: string, cal: Calibration, terms: Term[], pd: number): number {
  const on = (t: Term): boolean => terms.includes(t);
  const ratio = on('category') ? cal.category[p.category ?? 'Uncategorised']!.ratio : cal.global;
  const mo = on('momentum') ? momentumFactor(p.change_7d) : 1;
  const ru = on('runway') ? runwayFactor(ageDays(asOf, p.listed_at)) : 1;
  const br = on('breadth') ? breadthFactor(p.chains.length) : 1;
  return Math.max(1, Math.round(p.tvl_usd * ratio * mo * ru * br * pd));
}

export interface Score {
  ratio: number;
  parent: string | null;
  discount: number;
  ratio_source: string;
  momentum: number;
  runway: number;
  breadth: number;
  age_days: number | null;
  window: string;
  low: number;
  base: number;
  high: number;
  drop_per_1k: number;
}

/** Ranks 1..n of xs, ties sharing their average rank. */
function ranks(xs: number[]): number[] {
  const idx = xs.map((_, i) => i).sort((a, b) => xs[a]! - xs[b]! || a - b);
  const r = new Array<number>(xs.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && xs[idx[j + 1]!] === xs[idx[i]!]) j++;
    for (let t = i; t <= j; t++) r[idx[t]!] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return r;
}

/** Spearman rank correlation: Pearson on the ranks. */
export function spearman(xs: number[], ys: number[]): number {
  const a = ranks(xs);
  const b = ranks(ys);
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i]! - ma) * (b[i]! - mb);
    da += (a[i]! - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

export interface HeldOut {
  folds: number;
  n: number;
  model_err: number;
  naive_err: number;
  model_rho: number;
  naive_rho: number;
  fold_n: number[];
}

const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/**
 * Two-fold held-out check on the priced protocols. Priced protocols sorted by slug go to fold A (even
 * index) or B (odd). Each fold's market caps are hidden (set to null) and the model is calibrated on
 * the rest, then each hidden protocol is predicted: model = scoreProtocol's base, naive = TVL x the
 * training fold's global median mcap/TVL. Error = median |log10(pred / mcap)|; rho = Spearman.
 */
/** Held-out predictions for any set of terms: unrounded error, Spearman, fold sizes. */
function heldOutRun(protocols: Protocol[], asOf: string, terms: Term[], k: number): { err: number; rho: number; n: number; fold_n: number[] } {
  const priced = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0).map((p) => p.slug).sort();
  const fold = new Map(priced.map((s, i) => [s, i % 2]));
  const truth: number[] = [];
  const pred: number[] = [];
  const foldN = [0, 0];
  for (const f of [0, 1]) {
    const cal = calibrateRatios(protocols.map((p) => (fold.get(p.slug) === f ? { ...p, mcap_usd: null } : p)), k);
    for (const p of protocols) {
      if (fold.get(p.slug) !== f) continue;
      foldN[f]!++;
      truth.push(p.mcap_usd!);
      pred.push(valueOf(p, asOf, cal, terms, 1));
    }
  }
  return { err: median(pred.map((x, i) => Math.abs(Math.log10(x / truth[i]!)))), rho: spearman(pred, truth), n: truth.length, fold_n: foldN };
}

export interface Ablation {
  rows: { label: string; terms: string; err: number; rho: number }[];
  kept: Term[];
  verdict: { term: Term; kept: boolean; drop_err: number }[];
}

/**
 * Which terms earn their place: the cumulative path naive -> +category -> +momentum -> +runway ->
 * +breadth, each term dropped from the full model, then backward elimination (MODEL.keep_rule) picks
 * the kept set. The weights themselves are not tuned here; a term is only kept or switched off.
 */
export function ablation(protocols: Protocol[], asOf: string, k: number = MODEL.shrink_k): Ablation {
  const memo = new Map<string, { err: number; rho: number }>();
  const run = (terms: Term[]): { err: number; rho: number } => {
    const key = terms.join(' ');
    if (!memo.has(key)) memo.set(key, heldOutRun(protocols, asOf, terms, k));
    return memo.get(key)!;
  };
  const row = (label: string, terms: Term[]) => ({ label, terms: terms.join(' + ') || 'none', err: r3(run(terms).err), rho: r3(run(terms).rho) });
  const rows = [row('naive: TVL x global ratio', [])];
  for (let i = 1; i <= TERMS.length; i++) rows.push(row(`+ ${TERMS[i - 1]}`, TERMS.slice(0, i)));
  for (const t of TERMS) rows.push(row(`all four minus ${t}`, TERMS.filter((x) => x !== t)));
  let kept = [...TERMS];
  for (;;) {
    let best: Term[] | null = null;
    for (const t of kept) {
      const without = kept.filter((x) => x !== t);
      if (run(without).err < (best === null ? run(kept).err : run(best).err)) best = without;
    }
    if (best === null) break;
    kept = best;
  }
  rows.push(row('kept model', kept));
  const verdict = TERMS.map((t) => ({ term: t, kept: kept.includes(t), drop_err: r3(run(TERMS.filter((x) => x !== t)).err) }));
  return { rows, kept, verdict };
}

/**
 * Two-fold held-out check of the model with its kept terms against the naive TVL x global ratio.
 * Priced protocols sorted by slug go to fold A (even index) or B (odd); each fold's market caps are
 * hidden and the calibration rebuilt from the other. Error = median |log10(pred / mcap)|.
 */
export function heldOut(protocols: Protocol[], asOf: string, terms: Term[], k: number = MODEL.shrink_k): HeldOut {
  const m = heldOutRun(protocols, asOf, terms, k);
  const n = heldOutRun(protocols, asOf, [], k);
  return { folds: 2, n: m.n, model_err: r3(m.err), naive_err: r3(n.err), model_rho: r3(m.rho), naive_rho: r3(n.rho), fold_n: m.fold_n };
}

/** The implied value of one pre-token protocol and every factor behind it. */
export function scoreProtocol(p: Protocol, asOf: string, cal: Calibration, terms: Term[], parent: Protocol | null): Score {
  const fam = cal.family[familyOf(p.category)]!;
  const age = ageDays(asOf, p.listed_at);
  const on = (t: Term): boolean => terms.includes(t);
  const discount = parent === null ? 1 : MODEL.parent_discount;
  const base = valueOf(p, asOf, cal, terms, discount);
  const cat = cal.category[p.category ?? 'Uncategorised']!;
  const momentum = on('momentum') ? momentumFactor(p.change_7d) : 1;
  const runway = on('runway') ? runwayFactor(age) : 1;
  const breadth = on('breadth') ? breadthFactor(p.chains.length) : 1;
  return {
    parent: parent === null ? null : parent.name,
    discount,
    ratio: on('category') ? cat.ratio : cal.global,
    ratio_source: cat.n > 0 ? `${cat.n} priced ${p.category} protocol${cat.n === 1 ? '' : 's'}, shrunk toward ${familyOf(p.category)} family` : `no priced ${p.category ?? 'uncategorised'} protocol: ${familyOf(p.category)} family ratio`,
    momentum,
    runway,
    breadth,
    age_days: age,
    window: launchWindow(age),
    low: Math.max(1, Math.round(base * fam.low_k)),
    base,
    high: Math.max(1, Math.round(base * fam.high_k)),
    drop_per_1k: p.tvl_usd > 0 ? Math.round((base * MODEL.user_share / p.tvl_usd) * 1000 * 100) / 100 : 0,
  };
}
