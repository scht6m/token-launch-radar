// Farm plans: concrete steps per protocol, built from its category family, its chains and its record.
//
// Costs are this entry's planning estimates (typical gas per transaction in USD by chain, late 2026),
// not quotes. Every plan names the chain to farm on, the transactions it takes, the gas they cost,
// the capital that keeps gas under 5% of the position, how often to act and for how many weeks.

import type { Family, Protocol, Score } from './model.ts';
import { familyOf } from './model.ts';

/** Typical USD cost of one transaction, by chain. Unknown chains fall back to DEFAULT_GAS. */
export const GAS_USD: Record<string, number> = {
  Ethereum: 2.5, Bitcoin: 1.5, Tron: 1, Binance: 0.08, Arbitrum: 0.05, Optimism: 0.05, Base: 0.03,
  Avalanche: 0.05, Polygon: 0.02, Linea: 0.05, Scroll: 0.05, Mantle: 0.03, Sonic: 0.02, Monad: 0.02,
  Berachain: 0.03, Ink: 0.02, Plasma: 0.01, Unichain: 0.02, 'Hyperliquid L1': 0.01, Solana: 0.005,
  Sui: 0.01, Aptos: 0.005, Algorand: 0.001, Ripple: 0.001, Stellar: 0.001, Flare: 0.01, CORE: 0.02,
  'Robinhood Chain': 0.02, Arc: 0.01, xDai: 0.002, Celo: 0.005, Fantom: 0.01, Noble: 0.02, Bittensor: 0.01,
};
export const DEFAULT_GAS = 0.1;

export interface FamilyPlan {
  min_usd: number;
  tx_per_month: number;
  cadence: string;
  open: (n: string, c: string, cat: string) => string;
  repeat: string;
  risk: string;
}

export const PLANS: Record<Family, FamilyPlan> = {
  lending: {
    min_usd: 500, tx_per_month: 4, cadence: 'week',
    open: (n, c, cat) => `Supply a stablecoin on ${n} (${cat}) on ${c}, then borrow no more than 30% of it in a second asset so the account shows two-sided use; keep the health factor above 2.0.`,
    repeat: 'repay and re-borrow a small amount, or top up collateral, so activity shows in more than one week',
    risk: 'liquidation if collateral falls; oracle or bad-debt events on a young market',
  },
  vault: {
    min_usd: 1000, tx_per_month: 2, cadence: 'two weeks',
    open: (n, c, cat) => `Deposit into the largest ${cat} vault ${n} runs on ${c}; read the curator's allocation list and withdrawal delay before depositing.`,
    repeat: 'claim any points or rewards and re-check where the vault allocates; move to the vault with the deeper TVL if it shifts',
    risk: 'curator allocation to riskier markets; withdrawal queues of days in stress',
  },
  trading: {
    min_usd: 300, tx_per_month: 12, cadence: 'few days',
    open: (n, c, cat) => `Make a first swap or trade on ${n} (${cat}) on ${c} in a liquid pair, then add a two-sided LP position or a small hedged position worth half the budget.`,
    repeat: 'trade in the same liquid pair and rebalance the LP range; volume over many days counts more than one large trade',
    risk: 'impermanent loss on LP, funding and liquidation on perps; wash trading is usually filtered out',
  },
  rwa: {
    min_usd: 1000, tx_per_month: 1, cadence: 'month',
    open: (n, c, cat) => `Complete ${n}'s onboarding (KYC where required) and buy or mint its ${cat} product on ${c}; hold it in the wallet that onboarded.`,
    repeat: 'check the yield report and add to the position if the rate holds',
    risk: 'issuer and custody risk off-chain; redemption may be limited to business days',
  },
  restake: {
    min_usd: 500, tx_per_month: 1, cadence: 'month',
    open: (n, c, cat) => `Stake or delegate the native asset through ${n} (${cat}) on ${c}; note the unbonding period before committing.`,
    repeat: 'compound rewards and confirm the operator or pool you delegated to is still active',
    risk: 'slashing and unbonding delay; the asset you stake already trades and keeps its own price risk',
  },
  infra: {
    min_usd: 200, tx_per_month: 4, cadence: 'week',
    open: (n, c, cat) => `Use ${n} (${cat}) on ${c} for what it does: move, pay or settle a small amount through it rather than parking funds idle.`,
    repeat: 'repeat one real transaction through it, on a different day each time',
    risk: 'bridge or settlement risk; a chain-level token may never be offered to users',
  },
};

/** Assumptions of the farm verdict, all shown on the page. */
export const VERDICT = {
  airdrop_share: 0.1, // share of the token assumed to go to depositors, pro rata to TVL
  tbill_rate: 0.04, // a year: what the deposit would earn idle in T-bills instead
  farm_per_hour: 25, // net USD per hands-on hour at or above which a plan is FARM
  check_minutes_per_week: 5,
  exit_minutes: 10,
};

/** Hands-on minutes per step, by family: planning estimates (KYC makes RWA onboarding the longest). */
export const STEP_MINUTES: Record<Family, { fund: number; verify: number; open: number; repeat: number }> = {
  lending: { fund: 15, verify: 10, open: 15, repeat: 5 },
  vault: { fund: 15, verify: 10, open: 15, repeat: 5 },
  trading: { fund: 15, verify: 10, open: 20, repeat: 10 },
  rwa: { fund: 15, verify: 10, open: 45, repeat: 5 },
  restake: { fund: 15, verify: 10, open: 10, repeat: 5 },
  infra: { fund: 15, verify: 10, open: 10, repeat: 5 },
};

/** The chain to farm on: the cheapest among the first three chains DefiLlama lists for it. */
export function farmChain(chains: string[]): { chain: string; gas: number; primary: string } {
  const primary = chains[0] ?? 'Ethereum';
  let best = primary;
  for (const c of chains.slice(0, 3)) if ((GAS_USD[c] ?? DEFAULT_GAS) < (GAS_USD[best] ?? DEFAULT_GAS)) best = c;
  return { chain: best, gas: GAS_USD[best] ?? DEFAULT_GAS, primary };
}

function usd(x: number): string {
  // Thousands separators by hand: no locale data, so every machine writes the same bytes.
  if (x >= 100) return `$${String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
  if (x >= 1) return `$${x.toFixed(2)}`;
  return `$${x.toFixed(3)}`;
}

export interface FarmPlan {
  chain: string;
  primary_chain: string;
  gas_per_tx: number;
  weeks: number;
  tx_total: number;
  gas_total: number;
  min_capital: number;
  cadence: string;
  steps: string[];
  verdict: Verdict;
}

export interface Verdict {
  label: 'FARM' | 'MARGINAL' | 'SKIP';
  deposit: number;
  drop: number;
  gas: number;
  opportunity: number;
  cost: number;
  net: number;
  minutes: number;
  per_hour: number;
  farm_at_deposit: number | null;
}

const cents = (x: number): number => Math.round(x * 100) / 100;

/**
 * Is the plan worth the time? deposit = the plan's minimum capital; drop = base x airdrop_share x
 * deposit / TVL; cost = gas + deposit x tbill_rate x weeks / 52; net = drop - cost; hours = the plan's
 * hands-on minutes / 60. FARM when net per hour >= farm_per_hour, MARGINAL when net > 0, else SKIP.
 */
export function farmVerdict(base: number, tvl: number, deposit: number, gasTotal: number, weeks: number, minutes: number): Verdict {
  const drop = tvl > 0 ? cents(base * VERDICT.airdrop_share * deposit / tvl) : 0;
  const gas = cents(gasTotal);
  const opportunity = cents(deposit * VERDICT.tbill_rate * weeks / 52);
  const cost = cents(gas + opportunity);
  const net = cents(drop - cost);
  const perHour = cents(net / (minutes / 60));
  const label = perHour >= VERDICT.farm_per_hour ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP';
  // The deposit at which the same plan would reach farm_per_hour (drop and T-bill cost both scale with
  // it, gas and time do not), rounded up to $100; null when each extra dollar earns less than T-bills.
  const perDollar = (tvl > 0 ? base * VERDICT.airdrop_share / tvl : 0) - VERDICT.tbill_rate * weeks / 52;
  const farmAt = perDollar > 0 ? Math.ceil((VERDICT.farm_per_hour * minutes / 60 + gasTotal) / perDollar / 100) * 100 : null;
  return { label, deposit, drop, gas, opportunity, cost, net, minutes, per_hour: perHour, farm_at_deposit: farmAt };
}

/** One protocol's plan: 6 steps, each with cost, cadence or duration. */
export function farmPlan(p: Protocol, s: Score): FarmPlan {
  const fam = familyOf(p.category);
  const plan = PLANS[fam];
  const { chain, gas, primary } = farmChain(p.chains);
  const weeks = s.window === 'early' ? 12 : s.window === 'prime' ? 8 : 6;
  const txTotal = 3 + Math.ceil(plan.tx_per_month * weeks / 4.33);
  const gasTotal = txTotal * gas;
  const minCapital = Math.max(plan.min_usd, Math.ceil(gasTotal * 20 / 50) * 50);
  const cat = p.category ?? 'uncategorised';
  const t = STEP_MINUTES[fam];
  const repeats = Math.ceil(plan.tx_per_month * weeks / 4.33);
  const minutes = t.fund + t.verify + t.open + t.repeat * repeats + VERDICT.check_minutes_per_week * weeks + VERDICT.exit_minutes;
  const v = farmVerdict(s.base, p.tvl_usd, minCapital, gasTotal, weeks, minutes);
  const steps = [
    `Fund a fresh wallet on ${chain}${chain === primary ? '' : ` (cheaper than its main chain ${primary})`} with at least ${usd(minCapital)} plus ${usd(gasTotal)} for gas: about ${txTotal} transactions at ~${usd(gas)} each over ${weeks} weeks. (~${t.fund} min)`,
    `Reach ${p.name} through DefiLlama's page for it (slug ${p.slug}) and check the contract address before signing; DefiLlama records no token for it, so treat any "${p.name} token" offer as a scam until the team announces one. (~${t.verify} min)`,
    `${plan.open(p.name, chain, cat)} (~${t.open} min)`,
    `Every ${plan.cadence}: ${plan.repeat} (~${plan.tx_per_month} tx a month, ~${usd(plan.tx_per_month * gas)} gas a month on ${chain}). (~${t.repeat} min each time)`,
    `Hold the position ${weeks} weeks (${s.window === 'early' ? 'listed under 180 days ago: points programs often start early' : s.window === 'prime' ? 'listed 6 to 18 months ago: the usual window before a token' : 'long run with no token recorded: cap the time you commit'}); check the position and any points dashboard once a week. (~${VERDICT.check_minutes_per_week} min a week to check)`,
    `Exit rule: withdraw if TVL falls more than 25% in a week (now ${p.change_7d === null ? 'unreported' : `${p.change_7d > 0 ? '+' : ''}${p.change_7d.toFixed(1)}%`}) or a token launches; main risk: ${plan.risk}. (~${VERDICT.exit_minutes} min)`,
    `Verdict ${v.label}: a ${usd(v.deposit)} deposit for ${weeks} weeks expects a ${usd(v.drop)} drop (base value x ${VERDICT.airdrop_share * 100}% airdrop x deposit / TVL) minus ${usd(v.cost)} costs (gas ${usd(v.gas)} + ${usd(v.opportunity)} T-bill yield forgone at ${VERDICT.tbill_rate * 100}%/yr) = net ${v.net < 0 ? '-' : ''}${usd(Math.abs(v.net))} for ~${(minutes / 60).toFixed(1)} h hands-on, ${v.per_hour < 0 ? '-' : ''}${usd(Math.abs(v.per_hour))}/h (FARM at ${usd(VERDICT.farm_per_hour)}/h or more, MARGINAL if net > 0)${v.label === 'FARM' ? '' : v.farm_at_deposit === null ? '; no deposit size makes it FARM' : `; FARM from a ~${usd(v.farm_at_deposit)} deposit`}.`,
  ];
  return { chain, primary_chain: primary, gas_per_tx: gas, weeks, tx_total: txTotal, gas_total: Math.round(gasTotal * 100) / 100, min_capital: minCapital, cadence: plan.cadence, steps, verdict: v };
}
