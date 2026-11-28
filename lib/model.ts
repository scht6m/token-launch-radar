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
//      implied_base = tvl x ratio x momentum x runway x breadth, with a low/high band from the
//      family's interquartile mcap/TVL spread.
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
  version: 'tlr-1',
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
export function calibrateRatios(protocols: Protocol[]): Calibration {
  const priced = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const logs = (ps: Protocol[]): number[] => ps.map((p) => Math.log(p.mcap_usd! / p.tvl_usd));
  const allLogs = logs(priced);
  const gLog = median(allLogs);
  const k = MODEL.shrink_k;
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

export interface Score {
  ratio: number;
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

/** The implied value of one pre-token protocol and every factor behind it. */
export function scoreProtocol(p: Protocol, asOf: string, cal: Calibration): Score {
  const cat = cal.category[p.category ?? 'Uncategorised']!;
  const fam = cal.family[familyOf(p.category)]!;
  const age = ageDays(asOf, p.listed_at);
  const momentum = momentumFactor(p.change_7d);
  const runway = runwayFactor(age);
  const breadth = breadthFactor(p.chains.length);
  const base = Math.max(1, Math.round(p.tvl_usd * cat.ratio * momentum * runway * breadth));
  return {
    ratio: cat.ratio,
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
