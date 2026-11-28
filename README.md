# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/scht6m/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/scht6m/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar built from one frozen DefiLlama snapshot. It ranks the protocols whose DefiLlama record carries no token by an implied value, and gives each one a farm plan with costs.

- **Board:** 198 protocols ranked by implied value. That is all 40 on the watchlist plus every other protocol with no token recorded, except wrappers, bridges, liquid staking, exchange wallets and versioned copies. The skipped ones are listed on the *Set aside* tab with the reason for each.
- **Value model** (`lib/model.ts`): `calibrateRatios` works out the median market-cap/TVL ratio for each category from the snapshot's own 128 protocols that *do* trade a token. Each category's median is pulled toward its family's median (in log space), and each family's toward the overall median. `scoreProtocol` then computes
  `base = TVL × ratio[category] × momentum(change_7d) × runway(days with no token recorded) × breadth(chains)`.
  It also gives a low/high band from the family's quartile spread. No protocol name is special-cased.
- **Held-out check** (`heldOut`): the 128 priced protocols are split into two folds by slug order (even/odd). Each fold's market caps are hidden, the calibration is rebuilt from the other fold, and the hidden ones are predicted. On this snapshot the median |log10(pred/mcap)| is 0.626 for the model and 0.717 for the naive baseline (TVL × global ratio). Spearman is 0.476 vs 0.450. The model wins, but only by a modest margin.
- **Farm plans** (`lib/farm.ts`): six steps per protocol, based on its category family and chains. The plan farms on the cheapest of the first three chains listed for the protocol. It gives the number of transactions and the gas cost for each, the minimum capital that keeps gas under 5% of the position, how often to act, how many weeks to hold, an exit rule, and an estimate of the hands-on minutes for each step.
- **Dashboard** (`dashboard/`): plain HTML/CSS/JS that works offline from `file://`. `model.js` ports the model to the page. It recomputes all 198 values and the held-out check from the raw snapshot fields, compares them with the program's output, and shows the result in an integrity strip and in each detail panel. The page has sortable columns and filters (search, category, chain, minimum TVL, band: watchlist / not on watchlist / TVL below the $50M floor, launch window). A Token column shows that every ranked protocol has no token recorded. Each protocol has a detail panel showing the factor breakdown, value range, farm plan and raw record. There is also a Model tab with the formulas and calibration tables, and a Live tab with the priced protocols used for calibration. The view state is kept in the URL hash.

Implied value is this entry's model output, not a prediction that a token will launch. "No token recorded" means DefiLlama's record carries none. Not financial advice.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
# then open out/dashboard/index.html
```

It needs Node 22 or newer and nothing but the standard library. In the grader it reads `/input/snapshot.json` and writes `/output`: `board.json` (the ranked rows with `farm_steps`), `data.js` (the page's data), `dashboard/`, `screenshots/` and finally `dossier.json`. The output is deterministic: two runs produce byte-identical files, and the only date used is the snapshot's `as_of`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
