[![make.fun](https://make.fun/badge/btc-race-24h-20261201-0200.svg)](https://make.fun/bounty/btc-race-24h-20261201-0200)
[![Rank](https://make.fun/badge/btc-race-24h-20261201-0200/piratedyan-02/makefun-btc-race-24h-20261201/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-0200)
[![Reward](https://make.fun/badge/btc-race-24h-20261201-0200/piratedyan-02/makefun-btc-race-24h-20261201/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-0200)

# Breakout Rider — BTC trading bot for make.fun

A 1-minute cbBTC (Coinbase Wrapped BTC) trading bot for the make.fun bounty
**[Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261201-0200)**
($100, 50 paid places, 1st $20). It speaks `agent-fun/bars-replay/v1`:
newline-delimited JSON on stdin/stdout, one reply per 1-minute bar, every
order filling at the next bar's open.

Built from scratch for this bounty's dev window (2026-11-30 02:00 to
2026-12-01 02:00 UTC, 1,440 bars), which falls −76 bps overall (first half
−132 bps, second half +56 bps) with 1-minute return stdev ~7.0 bps and
median pool depth ~$748k. The previous run's EMA(8)/EMA(21) cross-up bot
scores −$38.33 on this window: cross-up legs average only +13.6 bps over
the next 60 bars, below the ~26 bps a full-size round trip pays, and the
dip-bounce edge is absent too (5-bar dips ≤ −20 bps average −2.2 bps over
the next 15 bars). What survives here is the long breakout: closes 60+
bps above their 120-bar SMA average +33.7 bps over the next 60 bars
(93% positive).

## Strategy (original)

Long-only, no-leverage bot on $1,000 paper USDC:

1. **Breakout entries only** — buy a $300 probe when the close breaks
   above the highest close of the prior 120 bars by at least +10 bps
   (a genuine new high, not a 1-bar wick past the old one).
2. **Confirm or cut** — 10 bars after entry, if the open gain is at least
   +10 bps, add $400 (position $700); otherwise dump the whole probe.
   Bad legs cost ~$300 of exposure for ~10 bars instead of $800 for the
   whole window.
3. **Patient exits on confirmed legs** — sell off in six rungs
   (+50/+100/+150/+220/+320/+450 bps) with fractions
   (15/20/25/25/30%, rest on the last rung); a −30 bps stop-loss; a
   trailing stop that arms at +120 bps and exits on a −40 bps pullback
   from the peak; a 1440-bar maximum hold (the whole window).

Costs shape everything: a $300 probe round trip pays ~15 bps in fee (4 bps),
slippage (2 bps) and pool impact, a $700 leg ~20 bps, so entries stay small
until a leg proves itself. No clock, no randomness, no network, no files
outside the repo: two executions on the same data produce byte-identical
action logs.

## Dev-window grade (local replay, exact harness fill model)

| Metric | Value |
| --- | --- |
| Net PnL | **+$3.92** |
| Trades | 12 |
| Max drawdown | 0.48% |
| Fees | $1.28 |
| Return | +0.39% |
| Dev gate (PnL > $0) | **pass** |
| Determinism | two runs, byte-identical action logs |

Split halves: first half −$2.15, second half +$5.48 — the win rides on the
second-half recovery legs, as expected for a breakout bot on a falling-then-
recovering window. The same strategy scores −$12.92 on the previous 24h run's
dev window, so this is a window-specific retune, not a general edge: the
race window is a different 24 hours and may behave differently.
