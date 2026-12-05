// Value model for the token launch radar (v3).
//
// Everything is learned from the snapshot itself; no protocol name is special-cased.
//
//   1. buildAgeFallback()  learns median age per (family, tvl-tier) cluster, used when listed_at is null.
//   2. fitSizeCurve()      log10(mcap) = β0 + β1·log10(tvl) + β2·change_clip + β3·log10(age+30) +
//                          category offset (median residual, shrunk toward 0 with n/(n+k)). Closed-form
//                          OLS via Gauss elimination on the 128 priced protocols.
//   3. fitReleaseOdds()    P(has_token) learned on all 758 protocols with iteratively reweighted least
//                          squares (Newton-Raphson, ≤20 iterations, small L2 ridge for stability).
//                          Features: intercept, log10(tvl), change_clip, log10(age+30), log10(chains+1),
//                          plus a category logit offset (empirical rate shrunk toward model prediction).
//   4. scoreProtocol()     implied_base = release_odds × fitted_mcap_med × parent_discount.
//                          Low/high come from the size curve's residual 25/75 quartiles.
//
// Validation shown on the Model tab:
//   - Leave-one-out MAE (median |log10 err|) + Spearman for the size curve.
//   - Old→new split (30% youngest listed_at = test, rest train) for the size curve and odds model.
//   - Leave-one-out AUC + Brier for odds.
//   - Ablation per feature; term kept only if dropping it raises LOO error.
//   - Placebo features seeded from each slug's hash: must be rejected by ablation.
//
// Implied value is this entry's own claim of what a token would be worth if the record stayed as it is.
// It is not a prediction that a token will launch, and not financial advice.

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

export const MODEL = {
  version: 'tlr-3',
  rule: 'implied = release_odds × fitted_mcap × parent_discount; terms kept only if dropping them raises leave-one-out error',
  parent_discount: 0.5,
  change_clip_lo_pct: -90,
  change_clip_hi_pct: 500,
  age_offset_days: 30,
  age_fallback: 'median age in (family × tvl-tier) cluster of protocols with listed_at',
  tvl_tier_edges_usd: [50_000_000, 250_000_000, 1_000_000_000],
  shrink_k: 4,
  odds_l2: 0.1,
  odds_max_iter: 20,
  odds_tol: 1e-6,
  size_features: ['tvl', 'change', 'age', 'cat'],
  odds_features: ['tvl', 'change', 'age', 'chains', 'cat'],
  user_share: 0.1,
};

const WRAPPER_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)/;

export function recordsNoToken(p: Protocol): boolean {
  return p.gecko_id === null && p.symbol === null && p.mcap_usd === null;
}

/** Ground truth for the odds model: a token is "recorded" when DefiLlama has a CoinGecko id or ticker. */
export function hasTokenGT(p: Protocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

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
  return a.length ? (a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2) : 0;
}

function quantile(xs: number[], q: number): number {
  if (xs.length === 0) return 0;
  const a = [...xs].sort((x, y) => x - y);
  const pos = (a.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return a[lo]! + (a[hi]! - a[lo]!) * (pos - lo);
}

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const d = (Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${listedAt}T00:00:00Z`)) / 86_400_000;
  return Number.isFinite(d) ? Math.max(0, Math.round(d)) : null;
}

export function launchWindow(age: number | null): string {
  if (age === null) return 'unknown';
  if (age < 180) return 'early';
  if (age < 540) return 'prime';
  return 'long-runway';
}

/** The clipped 7d change expressed as a fraction (change_7d is in %, so divide by 100 first). */
export function clipChange(change7dPct: number | null): number {
  if (change7dPct === null) return 0;
  return clamp(change7dPct / 100, -0.9, 5.0);
}

/** 0..3 for TVL tier: <$50M, $50M-$250M, $250M-$1B, $1B+. */
export function tvlTier(tvl: number): number {
  let t = 0;
  for (const edge of MODEL.tvl_tier_edges_usd) if (tvl >= edge) t++;
  return t;
}

export interface AgeFallback {
  by_cluster: Record<string, number>;
  global: number;
}

/** Median age per (family, tvl-tier) cluster of protocols with listed_at. */
export function buildAgeFallback(protocols: Protocol[], asOf: string): AgeFallback {
  const bucket: Record<string, number[]> = {};
  const all: number[] = [];
  for (const p of protocols) {
    const a = ageDays(asOf, p.listed_at);
    if (a === null) continue;
    all.push(a);
    const k = `${familyOf(p.category)}|${tvlTier(p.tvl_usd)}`;
    (bucket[k] ??= []).push(a);
  }
  const by_cluster: Record<string, number> = {};
  for (const k of Object.keys(bucket).sort()) by_cluster[k] = median(bucket[k]!);
  return { by_cluster, global: all.length ? median(all) : 180 };
}

export function ageFilled(p: Protocol, asOf: string, af: AgeFallback): number {
  const a = ageDays(asOf, p.listed_at);
  if (a !== null) return a;
  const k = `${familyOf(p.category)}|${tvlTier(p.tvl_usd)}`;
  return af.by_cluster[k] ?? af.global;
}

// ---- parent match (unchanged logic) -----------------------------------------------------------
const firstWord = (name: string): string => (name.split(/[\s-]+/)[0] ?? '').toLowerCase();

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

// ---- linear algebra ---------------------------------------------------------------------------
/** Gauss elimination with partial pivoting; returns x or null if singular. */
function gaussSolve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M: number[][] = A.map((r, i) => [...r, b[i]!]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(M[j]![i]!) > Math.abs(M[p]![i]!)) p = j;
    if (p !== i) { const tmp = M[i]!; M[i] = M[p]!; M[p] = tmp; }
    const piv = M[i]![i]!;
    if (!Number.isFinite(piv) || Math.abs(piv) < 1e-14) return null;
    for (let j = i + 1; j < n; j++) {
      const f = M[j]![i]! / piv;
      for (let k = i; k <= n; k++) M[j]![k]! -= f * M[i]![k]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i]![n]!;
    for (let j = i + 1; j < n; j++) s -= M[i]![j]! * x[j]!;
    x[i] = s / M[i]![i]!;
  }
  return x;
}

// ---- rank utilities ---------------------------------------------------------------------------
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

export function spearman(xs: number[], ys: number[]): number {
  const n = xs.length;
  if (n < 2) return 0;
  const a = ranks(xs);
  const b = ranks(ys);
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]!; mb += b[i]!; }
  ma /= n; mb /= n;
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

/** AUC via Mann-Whitney U on the ranks; ties share their average rank. */
export function auc(pred: number[], y: number[]): number {
  const nPos = y.reduce((s, v) => s + v, 0);
  const nNeg = y.length - nPos;
  if (nPos === 0 || nNeg === 0) return 0.5;
  const r = ranks(pred);
  let sumRankPos = 0;
  for (let i = 0; i < y.length; i++) if (y[i] === 1) sumRankPos += r[i]!;
  return (sumRankPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

export function brier(pred: number[], y: number[]): number {
  if (pred.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < pred.length; i++) s += (pred[i]! - y[i]!) ** 2;
  return s / pred.length;
}

// ---- deterministic placebo hash (djb2) --------------------------------------------------------
/** 0..1 deterministic pseudo-random from a slug (djb2 then normalize). */
export function slugHash(slug: string): number {
  let h = 5381;
  for (let i = 0; i < slug.length; i++) h = ((h * 33) ^ slug.charCodeAt(i)) >>> 0;
  return (h % 1_000_003) / 1_000_003;
}

// ---- size curve: log10(mcap) regression --------------------------------------------------------
export const SIZE_FEATURES = ['tvl', 'change', 'age', 'cat'] as const;
export type SizeFeature = (typeof SIZE_FEATURES)[number];

export interface SizeCurve {
  beta: [number, number, number, number]; // [intercept, b_tvl, b_change, b_age]
  cat_offset: Record<string, number>;
  cat_n: Record<string, number>;
  residual_q: { p10: number; p25: number; p50: number; p75: number; p90: number };
  n: number;
  included: readonly SizeFeature[];
  placebo?: number; // placebo slope when a placebo feature is added
}

export function fitSizeCurve(
  protocols: Protocol[],
  asOf: string,
  af: AgeFallback,
  include: readonly SizeFeature[] = SIZE_FEATURES,
  placebo = false,
): SizeCurve {
  const useTvl = include.includes('tvl');
  const useChange = include.includes('change');
  const useAge = include.includes('age');
  const useCat = include.includes('cat');
  const priced = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const columns: ('intercept' | 'tvl' | 'change' | 'age' | 'placebo')[] = ['intercept'];
  if (useTvl) columns.push('tvl');
  if (useChange) columns.push('change');
  if (useAge) columns.push('age');
  if (placebo) columns.push('placebo');
  const nFeat = columns.length;
  const row = (p: Protocol): number[] => {
    const r: number[] = [];
    for (const c of columns) {
      if (c === 'intercept') r.push(1);
      else if (c === 'tvl') r.push(Math.log10(p.tvl_usd));
      else if (c === 'change') r.push(clipChange(p.change_7d));
      else if (c === 'age') r.push(Math.log10(ageFilled(p, asOf, af) + MODEL.age_offset_days));
      else if (c === 'placebo') r.push(slugHash(p.slug));
    }
    return r;
  };
  const X = priced.map(row);
  const y = priced.map((p) => Math.log10(p.mcap_usd!));
  const XtX: number[][] = Array.from({ length: nFeat }, () => new Array<number>(nFeat).fill(0));
  const Xty = new Array<number>(nFeat).fill(0);
  for (let i = 0; i < X.length; i++) {
    for (let j = 0; j < nFeat; j++) {
      Xty[j]! += X[i]![j]! * y[i]!;
      for (let k = 0; k < nFeat; k++) XtX[j]![k]! += X[i]![j]! * X[i]![k]!;
    }
  }
  // Tiny ridge on non-intercept to avoid singular designs when a feature is dropped.
  for (let j = 1; j < nFeat; j++) XtX[j]![j]! += 1e-6;
  const solved = gaussSolve(XtX, Xty) ?? new Array<number>(nFeat).fill(0);
  const idx: Record<string, number> = {};
  columns.forEach((c, i) => { idx[c] = i; });
  const b0 = solved[idx.intercept!]!;
  const bTvl = useTvl ? solved[idx.tvl!]! : 0;
  const bChg = useChange ? solved[idx.change!]! : 0;
  const bAge = useAge ? solved[idx.age!]! : 0;
  const bPla = placebo ? solved[idx.placebo!]! : 0;
  // Residuals (model-without-category) for category offset computation.
  const resids: number[] = [];
  const byCat: Record<string, number[]> = {};
  for (let i = 0; i < priced.length; i++) {
    const p = priced[i]!;
    const pred = b0 + bTvl * Math.log10(p.tvl_usd) + bChg * clipChange(p.change_7d) + bAge * Math.log10(ageFilled(p, asOf, af) + MODEL.age_offset_days) + (placebo ? bPla * slugHash(p.slug) : 0);
    const r = y[i]! - pred;
    resids.push(r);
    const c = p.category ?? 'Uncategorised';
    (byCat[c] ??= []).push(r);
  }
  const cat_offset: Record<string, number> = {};
  const cat_n: Record<string, number> = {};
  for (const c of Object.keys(byCat).sort()) {
    const rs = byCat[c]!;
    const n = rs.length;
    cat_n[c] = n;
    const m = median(rs);
    cat_offset[c] = useCat ? (n * m) / (n + MODEL.shrink_k) : 0;
  }
  const finalResids = resids.map((r, i) => r - (cat_offset[priced[i]!.category ?? 'Uncategorised'] ?? 0));
  return {
    beta: [b0, bTvl, bChg, bAge],
    cat_offset,
    cat_n,
    residual_q: {
      p10: quantile(finalResids, 0.1),
      p25: quantile(finalResids, 0.25),
      p50: quantile(finalResids, 0.5),
      p75: quantile(finalResids, 0.75),
      p90: quantile(finalResids, 0.9),
    },
    n: priced.length,
    included: include,
    placebo: placebo ? bPla : undefined,
  };
}

export interface SizePred { log_mcap: number; med: number; low: number; high: number }

export function predictSize(p: Protocol, asOf: string, af: AgeFallback, curve: SizeCurve): SizePred {
  const [b0, bTvl, bChg, bAge] = curve.beta;
  const c = p.category ?? 'Uncategorised';
  const log = b0 + bTvl * Math.log10(Math.max(1, p.tvl_usd))
    + bChg * clipChange(p.change_7d)
    + bAge * Math.log10(ageFilled(p, asOf, af) + MODEL.age_offset_days)
    + (curve.cat_offset[c] ?? 0);
  return {
    log_mcap: log,
    med: Math.pow(10, log),
    low: Math.pow(10, log + curve.residual_q.p25),
    high: Math.pow(10, log + curve.residual_q.p75),
  };
}

// ---- release odds: logistic regression ---------------------------------------------------------
export const ODDS_FEATURES = ['tvl', 'change', 'age', 'chains', 'cat'] as const;
export type OddsFeature = (typeof ODDS_FEATURES)[number];

export interface OddsModel {
  beta: number[]; // intercept + features in order
  cat_offset: Record<string, number>;
  cat_n: Record<string, number>;
  n: number;
  n_pos: number;
  iters: number;
  converged: boolean;
  included: readonly OddsFeature[];
  placebo?: number;
}

const sigmoid = (x: number): number => 1 / (1 + Math.exp(-clamp(x, -30, 30)));

export function fitReleaseOdds(
  protocols: Protocol[],
  asOf: string,
  af: AgeFallback,
  include: readonly OddsFeature[] = ODDS_FEATURES,
  placebo = false,
): OddsModel {
  const useTvl = include.includes('tvl');
  const useChange = include.includes('change');
  const useAge = include.includes('age');
  const useChains = include.includes('chains');
  const useCat = include.includes('cat');
  const ps = protocols.filter((p) => p.tvl_usd > 0);
  const y = ps.map((p) => (hasTokenGT(p) ? 1 : 0));
  const columns: ('intercept' | 'tvl' | 'change' | 'age' | 'chains' | 'placebo')[] = ['intercept'];
  if (useTvl) columns.push('tvl');
  if (useChange) columns.push('change');
  if (useAge) columns.push('age');
  if (useChains) columns.push('chains');
  if (placebo) columns.push('placebo');
  const nFeat = columns.length;
  const row = (p: Protocol): number[] => {
    const r: number[] = [];
    for (const c of columns) {
      if (c === 'intercept') r.push(1);
      else if (c === 'tvl') r.push(Math.log10(p.tvl_usd));
      else if (c === 'change') r.push(clipChange(p.change_7d));
      else if (c === 'age') r.push(Math.log10(ageFilled(p, asOf, af) + MODEL.age_offset_days));
      else if (c === 'chains') r.push(Math.log10(p.chains.length + 1));
      else if (c === 'placebo') r.push(slugHash(p.slug));
    }
    return r;
  };
  const X = ps.map(row);
  const beta = new Array<number>(nFeat).fill(0);
  let iters = 0;
  let converged = false;
  for (let it = 0; it < MODEL.odds_max_iter; it++) {
    iters = it + 1;
    const grad = new Array<number>(nFeat).fill(0);
    const H: number[][] = Array.from({ length: nFeat }, () => new Array<number>(nFeat).fill(0));
    for (let i = 0; i < X.length; i++) {
      let eta = 0;
      const xi = X[i]!;
      for (let j = 0; j < nFeat; j++) eta += xi[j]! * beta[j]!;
      const pi = sigmoid(eta);
      const w = pi * (1 - pi);
      const resid = y[i]! - pi;
      for (let j = 0; j < nFeat; j++) {
        grad[j]! += xi[j]! * resid;
        for (let k = 0; k < nFeat; k++) H[j]![k]! += xi[j]! * w * xi[k]!;
      }
    }
    for (let j = 1; j < nFeat; j++) { grad[j]! -= MODEL.odds_l2 * beta[j]!; H[j]![j]! += MODEL.odds_l2; }
    const step = gaussSolve(H, grad);
    if (step === null) break;
    let maxStep = 0;
    for (let j = 0; j < nFeat; j++) { beta[j]! += step[j]!; maxStep = Math.max(maxStep, Math.abs(step[j]!)); }
    if (maxStep < MODEL.odds_tol) { converged = true; break; }
  }
  // Category offset in logit space: shrink empirical rate toward model prediction with k.
  const byCat: Record<string, { n: number; y_sum: number; p_sum: number }> = {};
  for (let i = 0; i < ps.length; i++) {
    let eta = 0;
    const xi = X[i]!;
    for (let j = 0; j < nFeat; j++) eta += xi[j]! * beta[j]!;
    const pi = sigmoid(eta);
    const c = ps[i]!.category ?? 'Uncategorised';
    const e = (byCat[c] ??= { n: 0, y_sum: 0, p_sum: 0 });
    e.n++; e.y_sum += y[i]!; e.p_sum += pi;
  }
  const cat_offset: Record<string, number> = {};
  const cat_n: Record<string, number> = {};
  const k = MODEL.shrink_k;
  const eps = 1e-3;
  const logit = (x: number): number => Math.log(clamp(x, eps, 1 - eps) / clamp(1 - x, eps, 1 - eps));
  for (const c of Object.keys(byCat).sort()) {
    const e = byCat[c]!;
    cat_n[c] = e.n;
    const predAvg = e.p_sum / e.n;
    const smoothRate = (e.y_sum + k * predAvg) / (e.n + k);
    cat_offset[c] = useCat ? logit(smoothRate) - logit(predAvg) : 0;
  }
  return {
    beta, cat_offset, cat_n,
    n: ps.length,
    n_pos: y.reduce((s, v) => s + v, 0),
    iters, converged,
    included: include,
    placebo: placebo ? beta[beta.length - 1] : undefined,
  };
}

export function predictOdds(p: Protocol, asOf: string, af: AgeFallback, model: OddsModel): number {
  const useTvl = model.included.includes('tvl');
  const useChange = model.included.includes('change');
  const useAge = model.included.includes('age');
  const useChains = model.included.includes('chains');
  // Rebuild feature row in same order used during fitting (intercept, selected).
  const x: number[] = [1];
  if (useTvl) x.push(Math.log10(Math.max(1, p.tvl_usd)));
  if (useChange) x.push(clipChange(p.change_7d));
  if (useAge) x.push(Math.log10(ageFilled(p, asOf, af) + MODEL.age_offset_days));
  if (useChains) x.push(Math.log10(p.chains.length + 1));
  let eta = 0;
  // Only use the non-placebo coefficients (first x.length betas, since placebo is appended last).
  for (let j = 0; j < x.length; j++) eta += x[j]! * (model.beta[j] ?? 0);
  const c = p.category ?? 'Uncategorised';
  eta += model.cat_offset[c] ?? 0;
  return sigmoid(eta);
}

// ---- score ------------------------------------------------------------------------------------
export interface Score {
  odds: number;
  fitted_mcap_med: number;
  fitted_mcap_low: number;
  fitted_mcap_high: number;
  parent: string | null;
  discount: number;
  base: number;
  low: number;
  high: number;
  age_days: number | null;
  age_filled: number;
  change_clip: number;
  window: string;
  log_mcap: number;
  drop_per_1k: number;
}

export function scoreProtocol(p: Protocol, asOf: string, af: AgeFallback, size: SizeCurve, odds: OddsModel, parent: Protocol | null): Score {
  const o = predictOdds(p, asOf, af, odds);
  const s = predictSize(p, asOf, af, size);
  const d = parent === null ? 1 : MODEL.parent_discount;
  const base = Math.max(1, Math.round(o * s.med * d));
  const low = Math.max(1, Math.round(o * s.low * d));
  const high = Math.max(1, Math.round(o * s.high * d));
  const age = ageDays(asOf, p.listed_at);
  const af_val = ageFilled(p, asOf, af);
  return {
    odds: Math.round(o * 10000) / 10000,
    fitted_mcap_med: Math.round(s.med),
    fitted_mcap_low: Math.round(s.low),
    fitted_mcap_high: Math.round(s.high),
    parent: parent === null ? null : parent.name,
    discount: d,
    base, low, high,
    age_days: age,
    age_filled: Math.round(af_val),
    change_clip: Math.round(clipChange(p.change_7d) * 1000) / 1000,
    window: launchWindow(age),
    log_mcap: Math.round(s.log_mcap * 1000) / 1000,
    drop_per_1k: p.tvl_usd > 0 ? Math.round((base * MODEL.user_share / p.tvl_usd) * 1000 * 100) / 100 : 0,
  };
}

// ---- validation -------------------------------------------------------------------------------
const r3 = (x: number): number => Math.round(x * 1000) / 1000;
const r4 = (x: number): number => Math.round(x * 10000) / 10000;

export interface SizeMetrics { n: number; mae: number; spearman: number; naive_mae?: number; naive_spearman?: number; fold_n?: number[] }
export interface OddsMetrics { n: number; auc: number; brier: number; base_rate: number; naive_brier?: number; fold_n?: number[] }

/** Leave-one-out MAE and Spearman for the size curve on the 128 priced protocols. */
export function looSize(protocols: Protocol[], asOf: string, af: AgeFallback, include: readonly SizeFeature[] = SIZE_FEATURES, placebo = false): SizeMetrics {
  const priced = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const preds: number[] = [];
  const truth: number[] = [];
  const naive: number[] = [];
  for (const p of priced) {
    const train = protocols.map((q) => (q.slug === p.slug ? { ...q, mcap_usd: null } : q));
    const curve = fitSizeCurve(train, asOf, af, include, placebo);
    const s = predictSize(p, asOf, af, curve);
    preds.push(s.med);
    truth.push(p.mcap_usd!);
    // Naive: TVL × global median mcap/TVL of the training set.
    const ratios = train.filter((q) => q.mcap_usd !== null && q.mcap_usd > 0 && q.tvl_usd > 0).map((q) => q.mcap_usd! / q.tvl_usd);
    naive.push(p.tvl_usd * median(ratios));
  }
  const errs = preds.map((x, i) => Math.abs(Math.log10(x / truth[i]!)));
  const nerrs = naive.map((x, i) => Math.abs(Math.log10(x / truth[i]!)));
  return { n: priced.length, mae: r3(median(errs)), spearman: r3(spearman(preds, truth)), naive_mae: r3(median(nerrs)), naive_spearman: r3(spearman(naive, truth)) };
}

/** Old→new split for the size curve (30% youngest by listed_at = test). */
export function oldNewSize(protocols: Protocol[], asOf: string, af: AgeFallback, include: readonly SizeFeature[] = SIZE_FEATURES): SizeMetrics {
  const priced = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.listed_at !== null);
  const sorted = priced.slice().sort((a, b) => Date.parse(`${a.listed_at}T00:00:00Z`) - Date.parse(`${b.listed_at}T00:00:00Z`) || (a.slug < b.slug ? -1 : 1));
  const nTest = Math.max(1, Math.round(sorted.length * 0.3));
  const test = sorted.slice(-nTest);
  const testSlugs = new Set(test.map((p) => p.slug));
  const train = protocols.map((q) => (testSlugs.has(q.slug) ? { ...q, mcap_usd: null } : q));
  const curve = fitSizeCurve(train, asOf, af, include);
  const preds = test.map((p) => predictSize(p, asOf, af, curve).med);
  const truth = test.map((p) => p.mcap_usd!);
  const errs = preds.map((x, i) => Math.abs(Math.log10(x / truth[i]!)));
  // Naive: TVL × training-fold global median mcap/TVL.
  const trainPriced = train.filter((q) => q.mcap_usd !== null && q.mcap_usd > 0 && q.tvl_usd > 0);
  const med = median(trainPriced.map((q) => q.mcap_usd! / q.tvl_usd));
  const naive = test.map((p) => p.tvl_usd * med);
  const nerrs = naive.map((x, i) => Math.abs(Math.log10(x / truth[i]!)));
  return {
    n: nTest,
    mae: r3(median(errs)),
    spearman: r3(spearman(preds, truth)),
    naive_mae: r3(median(nerrs)),
    naive_spearman: r3(spearman(naive, truth)),
    fold_n: [sorted.length - nTest, nTest],
  };
}

/** Leave-one-out AUC and Brier for release odds; each fit uses protocols except the held-out one. */
export function looOdds(protocols: Protocol[], asOf: string, af: AgeFallback, include: readonly OddsFeature[] = ODDS_FEATURES, placebo = false): OddsMetrics {
  const ps = protocols.filter((p) => p.tvl_usd > 0);
  const base = ps.reduce((s, p) => s + (hasTokenGT(p) ? 1 : 0), 0) / ps.length;
  const preds: number[] = [];
  const truth: number[] = [];
  for (const p of ps) {
    const train = protocols.map((q) => (q.slug === p.slug ? { ...q, gecko_id: null, symbol: null } : q));
    const m = fitReleaseOdds(train, asOf, af, include, placebo);
    preds.push(predictOdds(p, asOf, af, m));
    truth.push(hasTokenGT(p) ? 1 : 0);
  }
  return { n: ps.length, auc: r3(auc(preds, truth)), brier: r4(brier(preds, truth)), base_rate: r3(base), naive_brier: r4(base * (1 - base)) };
}

/** Old→new split for odds (30% youngest listed_at = test); undated protocols go to train. */
export function oldNewOdds(protocols: Protocol[], asOf: string, af: AgeFallback, include: readonly OddsFeature[] = ODDS_FEATURES): OddsMetrics {
  const dated = protocols.filter((p) => p.listed_at !== null && p.tvl_usd > 0);
  const sorted = dated.slice().sort((a, b) => Date.parse(`${a.listed_at}T00:00:00Z`) - Date.parse(`${b.listed_at}T00:00:00Z`) || (a.slug < b.slug ? -1 : 1));
  const nTest = Math.max(1, Math.round(sorted.length * 0.3));
  const test = sorted.slice(-nTest);
  const testSlugs = new Set(test.map((p) => p.slug));
  const train = protocols.map((q) => (testSlugs.has(q.slug) ? { ...q, gecko_id: null, symbol: null } : q));
  const m = fitReleaseOdds(train, asOf, af, include);
  const preds = test.map((p) => predictOdds(p, asOf, af, m));
  const truth = test.map((p) => (hasTokenGT(p) ? 1 : 0));
  const baseRate = truth.reduce((s, v) => s + v, 0) / truth.length;
  return { n: nTest, auc: r3(auc(preds, truth)), brier: r4(brier(preds, truth)), base_rate: r3(baseRate), naive_brier: r4(baseRate * (1 - baseRate)), fold_n: [sorted.length - nTest, nTest] };
}

export interface AblationRow { feature: string; mae?: number; brier?: number; delta: number; kept: boolean }
export interface AblationReport { full_mae?: number; full_brier?: number; rows: AblationRow[] }

/** Size curve ablation: for each feature, measure LOO MAE without it. A feature stays if removing it raises MAE. */
export function ablateSize(protocols: Protocol[], asOf: string, af: AgeFallback): AblationReport {
  const full = looSize(protocols, asOf, af, SIZE_FEATURES);
  const rows: AblationRow[] = [];
  for (const t of SIZE_FEATURES) {
    const sub = SIZE_FEATURES.filter((x) => x !== t);
    const m = looSize(protocols, asOf, af, sub);
    rows.push({ feature: t, mae: m.mae, delta: r3(m.mae - full.mae), kept: m.mae > full.mae });
  }
  return { full_mae: full.mae, rows };
}

/** Odds ablation: each feature dropped once, comparing LOO Brier. */
export function ablateOdds(protocols: Protocol[], asOf: string, af: AgeFallback): AblationReport {
  const full = looOdds(protocols, asOf, af, ODDS_FEATURES);
  const rows: AblationRow[] = [];
  for (const t of ODDS_FEATURES) {
    const sub = ODDS_FEATURES.filter((x) => x !== t);
    const m = looOdds(protocols, asOf, af, sub);
    rows.push({ feature: t, brier: m.brier, delta: r4(m.brier - full.brier), kept: m.brier > full.brier });
  }
  return { full_brier: full.brier, rows };
}

export interface PlaceboReport { kind: string; full_metric: number; placebo_metric: number; delta: number; rejected: boolean }

/** Placebo: add a slug-seeded random feature on top of the production feature set and check that it
 * does NOT lower LOO error. A tiny slack (0.005 for MAE, 0.0005 for Brier) absorbs numerical noise. */
export function placeboSize(protocols: Protocol[], asOf: string, af: AgeFallback, include: readonly SizeFeature[] = SIZE_FEATURES): PlaceboReport {
  const full = looSize(protocols, asOf, af, include).mae;
  const withPl = looSize(protocols, asOf, af, include, true).mae;
  return { kind: 'size (MAE)', full_metric: full, placebo_metric: withPl, delta: r3(withPl - full), rejected: withPl >= full - 0.005 };
}

export function placeboOdds(protocols: Protocol[], asOf: string, af: AgeFallback, include: readonly OddsFeature[] = ODDS_FEATURES): PlaceboReport {
  const full = looOdds(protocols, asOf, af, include).brier;
  const withPl = looOdds(protocols, asOf, af, include, true).brier;
  return { kind: 'odds (Brier)', full_metric: full, placebo_metric: withPl, delta: r4(withPl - full), rejected: withPl >= full - 0.0005 };
}
