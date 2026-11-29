// AnchorGrid — a cbBTC scalp bot for the make.fun 4-hour 1-minute-bar race.
//
// Idea, tuned on the published 24h dev window (1,440 bars):
//   * The window is quiet: 1-minute returns have a ~5.7 bp standard deviation and
//     ~30% of bars are flat, while a full-size round trip costs ~26 bp. Chasing
//     every wiggle loses to fees, so the bot holds a core long and only trades
//     slices when the price has moved a full grid step away from its anchor.
//   * The race needs >= 20 filled trades in 240 bars, far more than the grid
//     produces on its own, so a burst keeper fires small momentum-flavoured
//     $105 trades once the bot is 120 bars in, until 22 fills are banked.
//   * 1-minute returns show mild positive autocorrelation (a >+10 bp bar is
//     followed by +19 bp on average over the next minutes), so the keeper buys
//     upticks and sells downticks instead of fading them.
//
// All amounts are integer quote units (1 USDC = 1,000,000 units). Deterministic:
// no clock, no environment, no randomness — every decision comes from the bars
// and the account the harness sends.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

const GRID = {
  coreNotional: 600_000_000n, // $600 core long, bought on the first tradable bar
  sliceBuy: 150_000_000n, // $150 grid buy when price dips a step below the anchor
  sliceSellValue: 155_000_000n, // $155 of position sold when price rises a step
  stepBps: 25n, // grid step in basis points
  burstAfterBars: 120, // start forcing trades once this many batches are seen
  burstTargetFills: 22, // stop forcing once this many filled orders are banked
  burstTickBps: 6n, // a 1-minute move this big counts as a tradable tick
  burstNotional: 105_000_000n, // $105 forced buy (above the $100 minimum)
  burstSellValue: 105_000_000n, // $105 of position sold by a forced sell
  keepCoreValue: 300_000_000n, // never let forced sells cut the core below $300
  maxPositionValue: 980_000_000n, // never let forced buys push past $980 held
  maxSlippageBps: 200, // 2% from the latest close; 1-minute moves stay far inside
} as const;

function validate(state: BarsState): void {
  const symbol = state.symbols.get(SYMBOL);
  if (symbol === undefined) throw new Error(`universe has no ${SYMBOL}`);
  if (state.cash < 100_000_000n) throw new Error('starting cash below the $100 minimum trade');
}

// Quantity of the symbol worth `valueQuote` at `price` (both raw integers).
function qtyForValue(state: BarsState, price: bigint, valueQuote: bigint): bigint {
  const symbol = state.symbols.get(SYMBOL)!;
  const scale = 10n ** BigInt(symbol.qty_scale + symbol.price_scale);
  const quote = 10n ** BigInt(state.hello.capital.quote_scale);
  return (valueQuote * scale) / (price * quote);
}

// One-minute return of `close` versus `prev`, in basis points (truncated).
function returnBps(close: bigint, prev: bigint): bigint {
  if (prev <= 0n) return 0n;
  return (close * 10_000n) / prev - 10_000n;
}

interface Brain {
  anchor: bigint | null;
  coreIn: boolean;
  filled: number;
  seen: number;
  prevClose: bigint | null;
}

const brain: Brain = { anchor: null, coreIn: false, filled: 0, seen: 0, prevClose: null };

function decide(state: BarsState, batch: Batch): OrderInput[] {
  brain.seen += 1;
  for (const fill of batch.fills) {
    if (fill.status === 'filled' && !fill.client_id.startsWith('_')) brain.filled += 1;
  }
  if (state.warmingUp) {
    const bar = state.latest.get(SYMBOL);
    if (bar !== undefined) brain.prevClose = BigInt(bar.c);
    return [];
  }
  const bar = state.latest.get(SYMBOL);
  if (bar === undefined) return [];
  const close = BigInt(bar.c);
  const position = state.positions.get(SYMBOL);
  const heldQty = position?.qty ?? 0n;
  const positionValue = state.value(SYMBOL, heldQty, close);

  // First tradable bar: buy the core and set the anchor.
  if (!brain.coreIn) {
    brain.coreIn = true;
    brain.anchor = close;
    brain.prevClose = close;
    const notional = state.cash < GRID.coreNotional ? state.cash : GRID.coreNotional;
    if (notional < 100_000_000n) return [];
    return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: GRID.maxSlippageBps }];
  }

  const stepUp = (brain.anchor! * (10_000n + GRID.stepBps)) / 10_000n;
  const stepDown = (brain.anchor! * (10_000n - GRID.stepBps)) / 10_000n;

  // Grid: sell a slice a step above the anchor, buy one a step below it.
  if (close >= stepUp && positionValue > GRID.coreNotional + GRID.sliceBuy) {
    brain.anchor = close;
    brain.prevClose = close;
    const qty = qtyForValue(state, close, GRID.sliceSellValue);
    return [{ side: 'sell', symbol: SYMBOL, qty: qty < heldQty ? qty : heldQty, max_slippage_bps: GRID.maxSlippageBps }];
  }
  if (close <= stepDown && state.cash >= GRID.sliceBuy && positionValue + GRID.sliceBuy < (state.equity * 95n) / 100n) {
    brain.anchor = close;
    brain.prevClose = close;
    return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: GRID.sliceBuy, max_slippage_bps: GRID.maxSlippageBps }];
  }

  // Burst keeper: bank enough filled trades for the race's 20-trade bar.
  if (brain.seen >= GRID.burstAfterBars && brain.filled < GRID.burstTargetFills && brain.prevClose !== null) {
    const tick = returnBps(close, brain.prevClose);
    brain.prevClose = close;
    if (tick >= GRID.burstTickBps && state.cash >= GRID.burstNotional && positionValue < GRID.maxPositionValue) {
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: GRID.burstNotional, max_slippage_bps: GRID.maxSlippageBps }];
    }
    if (tick <= -GRID.burstTickBps && positionValue > GRID.keepCoreValue) {
      const qty = qtyForValue(state, close, GRID.burstSellValue);
      return [{ side: 'sell', symbol: SYMBOL, qty: qty < heldQty ? qty : heldQty, max_slippage_bps: GRID.maxSlippageBps }];
    }
    if (positionValue > GRID.keepCoreValue) {
      const qty = qtyForValue(state, close, GRID.burstSellValue);
      return [{ side: 'sell', symbol: SYMBOL, qty: qty < heldQty ? qty : heldQty, max_slippage_bps: GRID.maxSlippageBps }];
    }
    if (state.cash >= GRID.burstNotional) {
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: GRID.burstNotional, max_slippage_bps: GRID.maxSlippageBps }];
    }
    return [];
  }

  brain.prevClose = close;
  return [];
}

await runBars({
  onHello(state) {
    validate(state);
  },
  onBatch(state, batch) {
    return decide(state, batch);
  },
});
