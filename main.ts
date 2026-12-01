// Breakout Rider: a 1-minute cbBTC Donchian-breakout bot for
// agent-fun/bars-replay/v1 (make.fun btc-race-24h-20261201-0200).
//
// Built from scratch for THIS bounty's dev window (2026-11-30 02:00 to
// 2026-12-01 02:00 UTC, 1,440 bars), which falls -76 bps overall
// (first half -132 bps, second half +56 bps) with 1-minute return
// stdev ~7.0 bps and median pool depth ~$748k. The previous run's
// EMA(8)/EMA(21) cross-up strategy scores -$38.33 on it: cross-up legs
// average only +13.6 bps over the next 60 bars, below the ~26 bps a
// full-size round trip pays, and the dip-bounce edge is absent too
// (5-bar dips <= -20 bps average -2.2 bps over the next 15 bars).
// What survives on this window is the long breakout: closes 60+ bps
// above their 120-bar SMA average +33.7 bps over the next 60 bars
// (93% positive). So:
//
//   1. Breakout entries only: buy a $300 probe when the close breaks
//      above the highest close of the prior 120 bars by at least
//      +10 bps (a genuine new high, not a 1-bar wick past the old one).
//   2. Confirm or cut: 10 bars after entry, if the open gain is at
//      least +10 bps, add $400 (position $700); otherwise dump the
//      whole probe. Bad legs cost ~$300 of exposure for ~10 bars
//      instead of $800 for the whole window.
//   3. Patient exits on confirmed legs: sell off in six rungs
//      (+50/+100/+150/+220/+320/+450 bps) with fractions
//      (15/20/25/25/30%, rest on the last rung); a -30 bps stop-loss;
//      a trailing stop that arms at +120 bps and exits on a -40 bps
//      pullback from the peak; a 1440-bar maximum hold.
//
// Costs shape everything: a $300 probe round trip pays ~15 bps in fee
// (4 bps), slippage (2 bps) and pool impact, a $700 leg ~20 bps, so
// entries stay small until a leg proves itself.
//
// Deterministic: no clock, no randomness, no network, no files. Every
// decision is a pure function of the bars seen so far (plus hello.seed,
// unused). Runs under Node 22 type stripping: erasable syntax only,
// `.ts` imports.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const BPS = 10_000;
// Money is bigint micro-USDC (quote_scale 6): $1 = 1_000_000n.
const PROBE_NOTIONAL = 300_000_000n; // $300 probe on a breakout
const ADD_NOTIONAL = 400_000_000n; // $400 add once the leg confirms
const MAX_POSITION_VALUE = 700_000_000n; // $700 after the add
const MIN_NOTIONAL = 1_000_000n; // $1 (harness minimum this bounty)
const MAX_SLIPPAGE_BPS = 150;

// Strategy constants (basis points unless noted).
const WARMUP_BARS = 120; // bars of history before the first trade
const DONCHIAN_BARS = 120; // breakout looks back this many closes
const BREAKOUT_MIN_BPS = 10; // close must clear the old high by this much
const CONFIRM_BARS = 10; // bars after entry to confirm or cut the probe
const CONFIRM_GAIN_BPS = 10; // open gain that confirms the leg
const STOP_LOSS_BPS = -30;
const TRAIL_ARM_BPS = 120; // trailing stop arms once this far up
const TRAIL_DROP_BPS = 40; // ...then sells on this pullback from the peak
const MAX_HOLD_BARS = 1440;
const COOLDOWN_BARS = 1; // bars to wait after a full exit before re-entering
// Ladder: gain thresholds (bps) and the fraction of the remaining position
// each rung sells. The last rung sells everything left.
const RUNGS_BPS = [50, 100, 150, 220, 320, 450];
const RUNGS_NUM = [15n, 20n, 25n, 25n, 30n, 100n];
const RUNGS_DEN = 100n;

// Per-run strategy state.
const s = {
  closes: [] as number[],
  qty: 0, // whole cbBTC held (float bookkeeping; the harness is authoritative)
  avgEntry: 0, // USD per cbBTC, volume-weighted fill price
  peak: 0, // highest close since entry
  entryBar: -1,
  rung: 0,
  confirmed: false,
  added: false,
  lastExitSeq: -100,
};

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c) / 1e5; // USD per cbBTC (price_scale 5)

    // --- fold this batch's fills into our own position bookkeeping ---
    for (const f of batch.fills) {
      if (f.symbol !== SYMBOL || f.status !== 'filled') continue;
      const price = Number(f.price) / 1e5;
      const qty = Number(f.qty) / 1e8; // whole cbBTC (qty_scale 8)
      if (f.side === 'buy') {
        if (s.qty === 0) {
          s.entryBar = state.seq;
          s.avgEntry = price;
          s.peak = price;
          s.rung = 0;
          s.confirmed = false;
          s.added = false;
        } else {
          s.avgEntry = (s.avgEntry * s.qty + price * qty) / (s.qty + qty);
          if (price > s.peak) s.peak = price;
        }
        s.qty += qty;
      } else {
        s.qty -= qty;
        if (s.qty <= 1e-12) {
          s.qty = 0;
          s.avgEntry = 0;
          s.peak = 0;
          s.entryBar = -1;
          s.rung = 0;
          s.confirmed = false;
          s.added = false;
        }
      }
    }

    // --- update history with this bar's close ---
    s.closes.push(close);
    const n = s.closes.length;

    const heldQty = state.positions.get(SYMBOL)?.qty ?? 0n;
    const orders: OrderInput[] = [];

    if (s.qty > 0 && heldQty > 0n) {
      // --- in a position: ladder, confirm-or-cut, stops ---
      const gainBps = (close / s.avgEntry - 1) * BPS;
      const dropFromPeakBps = s.peak > 0 ? (s.peak / close - 1) * BPS : 0;
      const heldBars = state.seq - s.entryBar;

      // Laddered profit-taking: sell a slice at each rung.
      if (s.rung < RUNGS_BPS.length && gainBps >= RUNGS_BPS[s.rung]!) {
        const num = RUNGS_NUM[s.rung]!;
        let sellQty = (heldQty * num) / RUNGS_DEN;
        if (sellQty > heldQty) sellQty = heldQty;
        const sellValue = state.value(SYMBOL, sellQty);
        if (sellValue >= MIN_NOTIONAL) {
          s.rung++;
          orders.push({
            side: 'sell',
            symbol: SYMBOL,
            qty: sellQty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
        } else {
          // Remainder too small to split: close the whole position.
          s.lastExitSeq = state.seq;
          orders.push({
            side: 'sell',
            symbol: SYMBOL,
            qty: heldQty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
        }
        if (close > s.peak) s.peak = close;
        return orders;
      }

      // Confirm or cut: 10 bars after entry the leg must be up >= +10 bps.
      // If it is, add $400 once; if not, dump the whole probe.
      if (!s.confirmed && heldBars >= CONFIRM_BARS) {
        if (gainBps >= CONFIRM_GAIN_BPS) {
          s.confirmed = true;
          if (
            !s.added &&
            state.cash >= ADD_NOTIONAL &&
            state.value(SYMBOL, heldQty) < MAX_POSITION_VALUE
          ) {
            s.added = true;
            orders.push({
              side: 'buy',
              symbol: SYMBOL,
              notional_quote_units: ADD_NOTIONAL,
              max_slippage_bps: MAX_SLIPPAGE_BPS,
            });
            if (close > s.peak) s.peak = close;
            return orders;
          }
        } else {
          s.lastExitSeq = state.seq;
          orders.push({
            side: 'sell',
            symbol: SYMBOL,
            qty: heldQty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
          if (close > s.peak) s.peak = close;
          return orders;
        }
      }

      // Full exits: stop-loss, trailing stop, maximum hold.
      const stopOut =
        gainBps <= STOP_LOSS_BPS ||
        (gainBps >= TRAIL_ARM_BPS && dropFromPeakBps >= TRAIL_DROP_BPS) ||
        heldBars >= MAX_HOLD_BARS;
      if (stopOut) {
        s.lastExitSeq = state.seq;
        orders.push({
          side: 'sell',
          symbol: SYMBOL,
          qty: heldQty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
      if (close > s.peak) s.peak = close;
      return orders;
    }

    // --- flat: Donchian breakout entries ---
    if (
      n > DONCHIAN_BARS &&
      n >= WARMUP_BARS &&
      state.seq - s.lastExitSeq >= COOLDOWN_BARS &&
      state.cash >= MIN_NOTIONAL
    ) {
      // Highest close of the prior 120 bars (excluding this bar).
      let hi = 0;
      for (let j = n - 1 - DONCHIAN_BARS; j <= n - 2; j++) {
        if (s.closes[j]! > hi) hi = s.closes[j]!;
      }
      if (close > (hi * (BPS + BREAKOUT_MIN_BPS)) / BPS) {
        const notional =
          state.cash < PROBE_NOTIONAL ? state.cash : PROBE_NOTIONAL;
        if (notional >= MIN_NOTIONAL) {
          orders.push({
            side: 'buy',
            symbol: SYMBOL,
            notional_quote_units: notional,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
        }
      }
    }
    return orders;
  },
});
