# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/scht6m/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/scht6m/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar built from one frozen DefiLlama snapshot. Every protocol whose record carries no token is ranked by an **implied value** that is `release_odds × fitted_market_cap × parent_discount`, with both terms fitted from the snapshot itself and tested leave-one-out *and* old→new. Each row also carries a seven-step farm plan with its own gas and T-bill costs.

- **Board (`lib/model.ts`, `main.ts`):** 198 protocols ranked by implied value. That is the whole 40-row watchlist plus every other protocol that records no token, except wrappers, bridges, liquid staking, exchange wallets and versioned copies (listed on the *Set aside* tab with the reason for each).
- **Release odds model (`fitReleaseOdds`).** A logistic regression (Newton–Raphson IRLS with a small L2 ridge, Node standard library only) over all 758 protocols. Ground truth: `has_token = gecko_id != null OR symbol != null` (the 40 watchlist slugs are all false). Features: `log10(TVL)`, `clip(change_7d/100, -0.9, 5.0)` — the 7-day pulse the brief asks for — `log10(age_days+30)`, `log10(chains+1)`, and a shrunk per-category offset.
- **Market-cap size curve (`fitSizeCurve`).** Closed-form OLS `log10(mcap) = β0 + β1·log10(TVL) + β2·clip(change_7d/100) + β3·log10(age+30) + cat_offset` on the 128 priced protocols. Residual p25/p75 give each row's low/high band.
- **Parent token (`parentOf`).** A protocol whose name starts with the same word as one whose token already trades (for example *Manta Pacific* beside *Manta CeDeFi*) is multiplied by **0.5**; value tends to accrue to the parent. This is a name match only, so it can be wrong — the badge is shown on each affected row.
- **Honesty panel on the Model tab.** Two tests on every term:

  | Test · size curve | Model MAE | Naive MAE | Spearman | Beats naive |
  |---|---|---|---|---|
  | leave-one-out (n=128) | 0.551 | 0.705 | 0.383 | ✓ |
  | old→new (train=66, test=29) | 0.519 | 0.709 | 0.205 | ✓ |

  | Test · release odds | Model Brier | Naive Brier | AUC | Beats naive |
  |---|---|---|---|---|
  | leave-one-out (n=758) | 0.2059 | 0.2476 | 0.740 | ✓ |
  | old→new (train=451, test=194) | 0.2812 | 0.2245 | 0.621 | ✗ |

  MAE 0.551 means a typical size-curve prediction is off by a factor of ~3.6× (the leader is reported around 2.3–2.5×). The old→new odds test is unflattering by design: it refits only on protocols with a listing date, so its training base rate rises above the test fold and the naive baseline becomes strong. The leave-one-out test still clears both baselines.
- **Backward ablation.** Every feature is kept only if dropping it raises the leave-one-out error. On this snapshot the size curve keeps **TVL + age**; the release-odds model keeps **change + age + chains + category**. Dropped features stay in the code with β=0 so the dot product is unchanged.
- **Placebo check.** A deterministic slug-seeded random feature is added on top of each model. A sound model should not get better with it. Both size curve and release odds reject the placebo (delta ≥ 0).
- **Off-list rows and set-aside tab.** The watchlist is a floor, not a ceiling: 158 rows carry an *off-list* badge (no token recorded, same wrapper rules, no $50M TVL floor). 144 protocols are set aside with their reason stated. All 758 protocols land in exactly one accounting group, shown as a bar under the header.
- **Farm plans (`lib/farm.ts`) and verdict (`farmVerdict`).** Seven steps per protocol based on category family and chains; it picks the cheapest of the first three chains, counts transactions and gas, sets a minimum deposit so gas stays under 5% of position, says how often to act, how many weeks to hold, an exit rule, and estimates hands-on minutes per step. Verdict compares `implied × 10% airdrop share × deposit / TVL` against `gas + T-bill opportunity cost` divided by hands-on hours. **FARM** at $25/h or more, **MARGINAL** above zero, **SKIP** otherwise. For plans that are not FARM, the verdict also gives the deposit size at which they would become FARM. All assumptions are stated in the page and on each plan's last step.
- **Dashboard (`dashboard/`).** Plain HTML/CSS/JS that works offline from `file://`. `model.js` ports the model to the page: it recomputes every one of the 198 values plus the odds and the farm verdict from the raw record and shows an integrity strip and per-row recompute check. Sortable columns and filters (search, category, chain, minimum TVL, band: watchlist/off-list/below-floor, launch window, farm verdict); every protocol has its own full-width detail page (`#p=<slug>`); the Model tab carries the fitted coefficients, the honesty panel, the ablation table and the placebo verdict side by side.

Implied value is this entry's own claim of what a token would be worth if the record stayed as it is. It is not a prediction that a token will launch. "No token recorded" means DefiLlama's record carries none. Not financial advice.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
# then open out/dashboard/index.html
```

Node 22 or newer, standard library only. In the grader it reads `/input/snapshot.json` and writes `/output`: `board.json` (ranked rows with `farm_steps`, `odds`, `fitted_mcap_med/low/high`), `data.js` (the page's data), `dashboard/`, `screenshots/` and finally `dossier.json`. The output is deterministic: repeated runs produce byte-identical files, and the only date used is the snapshot's `as_of`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
