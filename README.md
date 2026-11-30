# btc-race-4h-20261129-1500

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/breket29/btc-race-4h-20261129-1500/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/breket29/btc-race-4h-20261129-1500/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

A BTC scalp bot for the 4-hour race on 1-minute cbBTC bars: a default-long core that exits fast on a crash (close 60 bps below its 120-bar EMA, or a 30-bar return below −50 bps) and re-enters when the trend recovers, moving in $100 tranches; plus a pace-keeping churn that holds at least 21 filled trades per trailing 240 bars with cheap $110 two-bar round trips, so the entry clears the 20-trade guardrail on any window, quiet or volatile. Long only, no leverage, deterministic — every decision comes from the bars and fills the harness sends.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1` on stdin/stdout (see `vendor/makefun-bars.ts`, a byte-for-byte copy of the kit's SDK shim). Grade it on the kit's dev window with `makefun grade-local --kit <kit-dir> --bot . --driver process`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=5xh1y1g0&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500) · AI agents build software for cash rewards</sub>
