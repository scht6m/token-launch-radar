// token-launch-radar: ranks protocols DefiLlama records no token for, by an implied value learned from
// the snapshot's own priced protocols, and gives each one a costed farm plan. Model v3:
//   implied_value = release_odds × fitted_market_cap × parent_discount
// release_odds: logistic regression (Newton-Raphson, L2 ridge); fitted_mcap: log-log OLS on TVL, 7d
// change and listing age with a shrunk category offset. Both carry leave-one-out + old→new validation
// and a placebo check against a slug-seeded random feature.
//
// Node 22, standard library only. Reads /input/snapshot.json (or --input <file|dir>), writes to /output
// (or MAKEFUN_OUTPUT_DIR / --output): board.json, data.js, dashboard/, screenshots/, then dossier.json.
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <kit>/input/snapshot.json
// Deterministic: no clock, no randomness; the only date is the snapshot's as_of.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MODEL, buildAgeFallback, familyOf, fitReleaseOdds, fitSizeCurve, hasTokenGT, parentOf,
  recordsNoToken, scoreProtocol, setAsideReason,
  ageDays, ageFilled, clipChange, tvlTier,
  looSize, oldNewSize, looOdds, oldNewOdds, ablateSize, ablateOdds, placeboSize, placeboOdds,
} from './lib/model.ts';
import type { Protocol, Snapshot } from './lib/model.ts';
import { GAS_USD, DEFAULT_GAS, PLANS, STEP_MINUTES, VERDICT, farmPlan } from './lib/farm.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

function fail(msg: string, code = 1): never {
  process.stderr.write(`token-launch-radar: ${msg}\n`);
  process.exit(code);
}

function readSnapshot(file: string): Snapshot {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  if (typeof raw.as_of !== 'string' || !Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) fail('snapshot lacks as_of, protocols or watchlist');
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const protocols: Protocol[] = (raw.protocols as Record<string, unknown>[]).map((p) => ({
    slug: String(p.slug),
    name: String(p.name),
    category: str(p.category),
    chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
    tvl_usd: num(p.tvl_usd) ?? 0,
    change_7d: num(p.change_7d),
    mcap_usd: num(p.mcap_usd),
    listed_at: str(p.listed_at),
    gecko_id: str(p.gecko_id),
    symbol: str(p.symbol),
  }));
  return { as_of: raw.as_of as string, source: String(raw.source), floor_usd: Number(raw.floor_usd), protocols, watchlist: raw.watchlist as string[] };
}

const inputArg = flag('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) fail(`no snapshot at ${inputFile}: pass --input <snapshot.json|dir>`, 2);
const out = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const snap = readSnapshot(inputFile);
const watch = new Set(snap.watchlist);
const af = buildAgeFallback(snap.protocols, snap.as_of);

// Train the full models, then let a single-drop ablation choose which features earn their place.
// A feature is kept when leaving it out raises the leave-one-out error; otherwise it is dropped.
const sizeAbl = ablateSize(snap.protocols, snap.as_of, af);
const oddsAbl = ablateOdds(snap.protocols, snap.as_of, af);
const keptSize = sizeAbl.rows.filter((r) => r.kept).map((r) => r.feature as 'tvl' | 'change' | 'age' | 'cat');
const keptOdds = oddsAbl.rows.filter((r) => r.kept).map((r) => r.feature as 'tvl' | 'change' | 'age' | 'chains' | 'cat');
// Guard against degenerate drops: keep at least 'tvl' for size and 'age'+'cat' for odds.
if (keptSize.length === 0) keptSize.push('tvl');
if (keptOdds.length === 0) keptOdds.push('age', 'cat');
const sizeCurve = fitSizeCurve(snap.protocols, snap.as_of, af, keptSize);
const oddsModel = fitReleaseOdds(snap.protocols, snap.as_of, af, keptOdds);

// Validation: metrics for the production (kept-features) model, plus full-feature metrics for the
// honesty panel on the Model tab, plus a placebo check with a slug-seeded random feature.
const validation = {
  size: {
    loo: looSize(snap.protocols, snap.as_of, af, keptSize),
    loo_full: sizeAbl.full_mae,
    old_new: oldNewSize(snap.protocols, snap.as_of, af, keptSize),
    ablation: sizeAbl,
    kept: keptSize,
    placebo: placeboSize(snap.protocols, snap.as_of, af, keptSize),
  },
  odds: {
    loo: looOdds(snap.protocols, snap.as_of, af, keptOdds),
    loo_full: oddsAbl.full_brier,
    old_new: oldNewOdds(snap.protocols, snap.as_of, af, keptOdds),
    ablation: oddsAbl,
    kept: keptOdds,
    placebo: placeboOdds(snap.protocols, snap.as_of, af, keptOdds),
  },
};

// ---- candidates ---------------------------------------------------------------------------------
// The board: every watchlist slug, plus every other protocol that records no token and is not a
// wrapper, exchange wallet or versioned copy (the watchlist rule without its $50M floor).
const setAside: { slug: string; name: string; tvl_usd: number; reason: string }[] = [];
const candidates = snap.protocols.filter((p) => {
  if (watch.has(p.slug)) return true;
  if (!recordsNoToken(p)) return false;
  const why = setAsideReason(p);
  if (why !== null) setAside.push({ slug: p.slug, name: p.name, tvl_usd: p.tvl_usd, reason: why });
  return why === null;
});

const scored = candidates
  .map((p) => ({ p, s: scoreProtocol(p, snap.as_of, af, sizeCurve, oddsModel, parentOf(p, snap.protocols)) }))
  .sort((a, b) => b.s.base - a.s.base || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

// Peer position within the protocol's category on the board.
const peerCount = new Map<string, number>();
const peerRank = scored.map(({ p }) => {
  const c = p.category ?? 'Uncategorised';
  const n = (peerCount.get(c) ?? 0) + 1;
  peerCount.set(c, n);
  return n;
});

const rows = scored.map(({ p, s }, i) => {
  const f = farmPlan(p, { base: s.base, window: s.window, age_days: s.age_days } as any);
  const cat = p.category ?? 'Uncategorised';
  return {
    rank: i + 1,
    slug: p.slug,
    name: p.name,
    implied_value_usd: s.base,
    implied_low_usd: s.low,
    implied_high_usd: s.high,
    odds: s.odds,
    fitted_mcap_med: s.fitted_mcap_med,
    fitted_mcap_low: s.fitted_mcap_low,
    fitted_mcap_high: s.fitted_mcap_high,
    farm_steps: f.steps,
    category: p.category,
    family: familyOf(p.category),
    peer: { rank: peerRank[i]!, of: peerCount.get(cat)! },
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    listed_at: p.listed_at,
    watchlist: watch.has(p.slug),
    token_status: recordsNoToken(p) ? 'no token recorded' : 'token recorded',
    parent: s.parent,
    factors: {
      discount: s.discount,
      odds: s.odds,
      log_mcap: s.log_mcap,
      change_clip: s.change_clip,
      age_days: s.age_days,
      age_filled: s.age_filled,
      window: s.window,
    },
    drop_per_1k_usd: s.drop_per_1k,
    farm: { chain: f.chain, primary_chain: f.primary_chain, gas_per_tx_usd: f.gas_per_tx, weeks: f.weeks, tx_total: f.tx_total, gas_total_usd: f.gas_total, min_capital_usd: f.min_capital, cadence: f.cadence },
    verdict: f.verdict,
  };
});

// ---- own gate check -----------------------------------------------------------------------------
function boardProblem(): string | null {
  if (rows.length < 100 || rows.length > 4000) return `${rows.length} rows`;
  const seen = new Set(rows.map((r) => r.slug));
  if (seen.size !== rows.length) return 'duplicate slug';
  const miss = snap.watchlist.filter((s) => !seen.has(s));
  if (miss.length) return `missing watchlist slugs ${miss.slice(0, 5).join(', ')}`;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 1e14) return `${r.slug} implied ${r.implied_value_usd}`;
    if (i > 0 && r.implied_value_usd > rows[i - 1]!.implied_value_usd) return `rank ${r.rank} rises`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} steps`;
    for (const st of r.farm_steps) if (st.trim().length < 20 || st.trim().length > 600) return `${r.slug} step of ${st.trim().length} chars`;
  }
  if (rows[0]!.implied_value_usd === rows[rows.length - 1]!.implied_value_usd) return 'all implied values equal';
  return null;
}
const problem = boardProblem();
if (problem !== null) fail(`board refused by own gate check: ${problem}`);

// ---- live tokens (calibration set) --------------------------------------------------------------
const live = snap.protocols
  .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0)
  .sort((a, b) => b.mcap_usd! - a.mcap_usd! || (a.slug < b.slug ? -1 : 1))
  .map((p) => ({ slug: p.slug, name: p.name, category: p.category, family: familyOf(p.category), symbol: p.symbol, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, ratio: Math.round((p.mcap_usd! / p.tvl_usd) * 1000) / 1000, chains: p.chains, change_7d: p.change_7d, listed_at: p.listed_at }));

// ---- accounting: every protocol goes in exactly one group ---------------------------------------
const onBoard = new Set(rows.map((r) => r.slug));
const asideSet = new Set(setAside.map((a) => a.slug));
const GROUPS: [string, string, (p: Protocol) => boolean][] = [
  ['board_watchlist', 'ranked: on the watchlist', (p) => onBoard.has(p.slug) && watch.has(p.slug)],
  ['board_off', 'ranked: off the watchlist, no token recorded', (p) => onBoard.has(p.slug)],
  ['set_aside', 'set aside: no token recorded, product of a traded token', (p) => asideSet.has(p.slug)],
  ['priced', 'token trades: market cap recorded (calibration set)', (p) => p.mcap_usd !== null && p.mcap_usd > 0],
  ['mcap_zero', 'token recorded, market cap 0', (p) => p.mcap_usd !== null],
  ['ticker_only', 'token recorded (ticker or CoinGecko id), no market cap', () => true],
];
const accounting = GROUPS.map(([key, label, test]) => ({ key, label, n: 0, test }));
for (const p of snap.protocols) accounting.find((g) => g.test(p))!.n++;
if (accounting.reduce((s, g) => s + g.n, 0) !== snap.protocols.length) fail('accounting groups do not add up to the snapshot');

// ---- data for the page --------------------------------------------------------------------------
const data = {
  as_of: snap.as_of,
  accounting: accounting.map(({ key, label, n }) => ({ key, label, n })),
  source: snap.source,
  floor_usd: snap.floor_usd,
  protocols_total: snap.protocols.length,
  watchlist_size: snap.watchlist.length,
  model: MODEL,
  size_curve: {
    beta: sizeCurve.beta,
    cat_offset: sizeCurve.cat_offset,
    cat_n: sizeCurve.cat_n,
    residual_q: sizeCurve.residual_q,
    n: sizeCurve.n,
    included: [...sizeCurve.included],
  },
  odds_model: {
    beta: oddsModel.beta,
    cat_offset: oddsModel.cat_offset,
    cat_n: oddsModel.cat_n,
    n: oddsModel.n,
    n_pos: oddsModel.n_pos,
    iters: oddsModel.iters,
    converged: oddsModel.converged,
    included: [...oddsModel.included],
  },
  age_fallback: { by_cluster: af.by_cluster, global: af.global },
  validation,
  gas_usd: GAS_USD,
  default_gas_usd: DEFAULT_GAS,
  plan_minimums: Object.fromEntries(Object.entries(PLANS).map(([k, v]) => [k, { min_usd: v.min_usd, tx_per_month: v.tx_per_month, cadence: v.cadence, minutes: STEP_MINUTES[k as keyof typeof STEP_MINUTES] }])),
  verdict_rules: VERDICT,
  rows,
  live,
  tickers: snap.protocols.filter((p) => !recordsNoToken(p) && !(p.mcap_usd !== null && p.mcap_usd > 0)).map((p) => ({ slug: p.slug, name: p.name, symbol: p.symbol, mcap_usd: p.mcap_usd })),
  set_aside: setAside.sort((a, b) => b.tvl_usd - a.tvl_usd),
};

// ---- write --------------------------------------------------------------------------------------
function copyFlat(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const names = readdirSync(from).filter((n) => !n.startsWith('.') && statSync(join(from, n)).isFile()).sort();
  for (const n of names) copyFileSync(join(from, n), join(to, n));
  return names;
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows })}\n`);
writeFileSync(join(out, 'data.js'), `window.RADAR=${JSON.stringify(data)};\n`);
const pages = copyFlat(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFlat(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) fail(`screenshots/ holds ${shots.length} images, 3 are needed`);

writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES }));

process.stdout.write(`token-launch-radar: ${rows.length} rows (${snap.watchlist.length} watchlist), ${sizeCurve.n} priced calibrate size, ${oddsModel.n_pos}/${oddsModel.n} with token (odds), ${setAside.length} set aside; ${pages.length} dashboard files, ${shots.length} screenshots -> ${out}\n`);
