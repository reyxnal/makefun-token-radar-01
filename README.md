# Expected Launch Ledger — value if it launches, odds that it does

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/reyxnal/makefun-token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/reyxnal/makefun-token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A make.fun `token-radar-01` entry. It ranks clean pre-token protocols from the sealed DefiLlama snapshot by **expected launch value**: the value a token would plausibly have if it launches, multiplied by the odds it launches in the next year. Every one of the 758 protocols is accounted for in a named lane.

Contest: [token-radar-01 — $1,325 USDC bounty](https://make.fun/c/token-radar-01).

## Model: expected-launch-ledger-1

```
conditional = 10^(intercept + slope × log10(TVL)) × category_shift × growth
expected    = conditional × launch_odds(age)
```

- The value curve is fitted on every run from the snapshot's live-token comps. The category shift is the median log residual inside a category, shrunk toward zero; categories with fewer than three live comps get no shift.
- A grid over shrinkage `k` and growth weight is scored by leave-one-out plus time-split error. The selected pair is the one with the lowest combined held-out median log error. Age and chain breadth were tested as value terms and dropped because they worsen leave-one-out error; age prices launch odds, chains price farm gas.
- Launch odds are next-365-day hazards from a logistic fit of token-recorded status on protocol age over dated protocols: `odds = (F(age+365) - F(age)) / (1 - F(age))`. Category odds were tested by Brier score and not kept.
- The board ranks the house watchlist plus clean below-floor pre-token protocols: no recorded token, not a product category, not a versioned listing, not a wrapped/staked product name, and not exchange-linked. Live-token protocols are anchors, token-recorded protocols without market cap are separated, and the rest are set aside with reasons.
- Rank ranges come from 200 bootstrap refits of value and odds together. Farm verdicts use the low end of the leave-one-out band, a 0.005% farmer share, $18/hour time, and a 4.5% capital charge; each row also carries its break-even share and net per hour.

## Run it

```
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json|directory>
```

Node 22, standard library only. With no arguments the program reads `/input/snapshot.json` and writes `/output`, as the grader does. Outputs: `board.json`, `data.js`, `dashboard/`, `screenshots/`, and `dossier.json`.

## Dashboard

The static page opens with an integrity strip (watchlist coverage, ranked rows, all 758 accounted for, and a live recompute count), lane accounting, model evidence with keep/drop tests, a live-comps chart, a sortable/filterable board, live-token anchors, and a detail view per protocol with value decomposition, farm economics, sensitivity, and the farm plan.

## Disclaimer

Implied values are this entry's model claims from a frozen snapshot, not predictions and not financial advice.
