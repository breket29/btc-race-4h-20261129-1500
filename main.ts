// BTC scalp race bot — btc-race-4h-20261129-1500
//
// Strategy: a default-long core with a fast crash exit, plus a pace-keeping
// churn that guarantees the 20-trade guardrail on any 4-hour window.
//
// Core: starts fully invested (long only). It exits to cash when the market
// turns hard down — either the close falls 60 bps below its 120-bar EMA or
// the 30-bar return drops below -50 bps — and re-enters when the close is
// back 20 bps above the EMA. It moves in $100 tranches, one order per bar,
// so a build or an exit is 10 filled trades and costs no more than one
// lump-sum move (fees and impact are proportional to size at these sizes).
//
// Pace churn: the race needs >= 20 filled trades per 240 bars, but a quiet
// 4-hour window gives the core only its 10 build trades. So the bot tracks
// filled trades over the trailing 240 bars and, whenever the count is below
// 21, opens a $110 two-bar round trip: sell $110 of the position (or buy
// $110 with cash when flat) and reverse it two bars later. Each pair costs
// roughly $0.17 in fees/slippage/impact and adds 2 trades, so the pace is
// maintained at the cheapest possible price. The churn never fires while a
// leg is pending and never fires during warm-up.
//
// Everything is deterministic: state comes only from the bars and fills the
// harness sends. No clock, no environment, no randomness.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// Money is in quote units: 1 USDC = 1,000,000 units.
const TRANCHE_UNITS = 100_000_000n; // $100 core tranche
const CHURN_UNITS = 110_000_000n; // $110 churn leg (a little above the $100 minimum,
// so the reverse leg still clears the minimum after fees)
const MIN_NOTIONAL = 100_000_000n; // $100 minimum per order
const MAX_SLIPPAGE_BPS = 100;

// Trend parameters, in basis points.
const EMA_SPAN = 120;
const EXIT_DEV_BPS = -60; // close this far below the EMA -> exit
const REENTER_DEV_BPS = 20; // close this far above the EMA -> re-enter
const EXIT_RET30_BPS = -50; // 30-bar return this bad -> exit
const RET30_LOOKBACK = 30;

// Pace parameters.
const PACE_WINDOW = 240; // trailing bars counted
const PACE_TARGET = 21; // keep at least this many filled trades per window
const CHURN_HOLD_BARS = 2; // bars between a churn leg and its reverse

// Quantity of CBBTC worth `notionalUnits` at `close`, in qty-scale units.
// value = qty * close * 10^quoteScale / 10^(qtyScale + priceScale)
// Rounded UP: a sell must be worth at least the $100 minimum at the latest
// close, and a truncated quantity could land a fraction of a unit short and
// be rejected (below_min_notional). Callers still cap the result at the
// quantity actually held, which empties the position and is always allowed.
function qtyForNotional(
  notionalUnits: bigint,
  close: bigint,
  qtyScale: number,
  priceScale: number,
  quoteScale: number,
): bigint {
  const num = notionalUnits * 10n ** BigInt(qtyScale + priceScale);
  const den = close * 10n ** BigInt(quoteScale);
  return (num + den - 1n) / den;
}

interface BotState {
  ema: number | null;
  closes: number[];
  fillsPerBar: number[];
  long: boolean;
  churnLeg: { side: 'buy' | 'sell'; age: number } | null;
}

const bot: BotState = {
  ema: null,
  closes: [],
  fillsPerBar: [],
  long: true,
  churnLeg: null,
};

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Count this batch's filled trades for the pace window.
    let filled = 0;
    for (const f of batch.fills) if (f.status === 'filled') filled += 1;
    bot.fillsPerBar.push(filled);
    if (bot.fillsPerBar.length > PACE_WINDOW) bot.fillsPerBar.shift();

    // No trading during warm-up: orders decided on warm-up bars are rejected.
    if (state.warmingUp) return [];

    // A minute the recorder took no sample has no CBBTC bar. Decide nothing
    // on stale prices; the fills above were still counted.
    let hasBar = false;
    for (const b of batch.bars) if (b.symbol === SYMBOL) { hasBar = true; break; }
    if (!hasBar) return [];

    const closeRaw = state.close(SYMBOL);
    if (closeRaw === null) return []; // no bar yet
    const sym = state.symbols.get(SYMBOL);
    if (sym === undefined) return [];
    const close = Number(closeRaw) / 10 ** sym.price_scale; // USDC per CBBTC
    const quoteScale = state.hello.capital.quote_scale;

    // Trend indicators from the close history (only the last 64 closes are
    // needed: the 30-bar return plus a little slack).
    bot.closes.push(close);
    if (bot.closes.length > 64) bot.closes.shift();
    if (bot.ema === null) bot.ema = close;
    else bot.ema += (2 / (EMA_SPAN + 1)) * (close - bot.ema);
    const devBps = ((close - bot.ema) / bot.ema) * 10_000;
    let ret30Bps = 0;
    if (bot.closes.length > RET30_LOOKBACK) {
      const old = bot.closes[bot.closes.length - 1 - RET30_LOOKBACK];
      ret30Bps = ((close - old) / old) * 10_000;
    }

    // Core state machine.
    if (bot.long && (devBps < EXIT_DEV_BPS || ret30Bps < EXIT_RET30_BPS)) bot.long = false;
    else if (!bot.long && devBps > REENTER_DEV_BPS) bot.long = true;

    const pos = state.positions.get(SYMBOL);
    const posQty = pos?.qty ?? 0n;
    const posValue = state.value(SYMBOL, posQty); // quote units at latest close
    const cash = state.cash;
    const equity = state.equity;
    const coreTarget = bot.long ? equity : 0n;

    const buy = (notional: bigint): OrderInput[] => {
      if (notional < MIN_NOTIONAL) return [];
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    };
    const sell = (qty: bigint): OrderInput[] => {
      if (qty <= 0n) return [];
      return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    };

    // 1. A churn leg whose reverse is due (2 bars after the opening leg).
    if (bot.churnLeg !== null) {
      const leg = bot.churnLeg;
      if (leg.age >= CHURN_HOLD_BARS) {
        bot.churnLeg = null;
        if (leg.side === 'buy' && cash >= MIN_NOTIONAL) {
          return buy(CHURN_UNITS < cash ? CHURN_UNITS : cash);
        }
        if (leg.side === 'sell' && posValue >= MIN_NOTIONAL) {
          const qty = qtyForNotional(CHURN_UNITS, closeRaw, sym.qty_scale, sym.price_scale, quoteScale);
          return sell(qty < posQty ? qty : posQty);
        }
        // Reverse leg impossible (too little cash / position): drop it.
      } else {
        bot.churnLeg = { side: leg.side, age: leg.age + 1 };
      }
    }

    // 2. Core tranche toward the target: one $100 step per bar.
    if (coreTarget - posValue >= TRANCHE_UNITS) {
      const notional = TRANCHE_UNITS < cash ? TRANCHE_UNITS : cash;
      const order = buy(notional);
      if (order.length > 0) return order;
    } else if (posValue - coreTarget >= TRANCHE_UNITS) {
      const qty = qtyForNotional(TRANCHE_UNITS, closeRaw, sym.qty_scale, sym.price_scale, quoteScale);
      const order = sell(qty < posQty ? qty : posQty);
      if (order.length > 0) return order;
    }

    // 3. Pace churn: open a $110 two-bar round trip when the trailing
    // 240-bar filled-trade count is below target.
    if (bot.churnLeg === null) {
      let recent = 0;
      for (const n of bot.fillsPerBar) recent += n;
      if (recent < PACE_TARGET) {
        if (posValue >= CHURN_UNITS) {
          const qty = qtyForNotional(CHURN_UNITS, closeRaw, sym.qty_scale, sym.price_scale, quoteScale);
          bot.churnLeg = { side: 'buy', age: 0 };
          return sell(qty < posQty ? qty : posQty);
        }
        if (cash >= CHURN_UNITS) {
          bot.churnLeg = { side: 'sell', age: 0 };
          return buy(CHURN_UNITS);
        }
      }
    }

    return [];
  },
});
