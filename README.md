[![make.fun](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/fulede9394/makefun-btc-scalp-4h/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/fulede9394/makefun-btc-scalp-4h/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)

# AnchorGrid — BTC scalp bot

Entry for [BTC scalp race on 1-minute bars: race a trading bot live for 4 hours](https://make.fun/bounty/btc-race-4h-20261129-1500) ($100, bars-replay/v1).

A cbBTC bot for 1-minute bars. The dev window is quiet (1-minute returns have a
~5.7 bp standard deviation, ~30% of bars flat) while a full-size round trip costs
~26 bp, so the bot holds a $600 core long and only trades $150 slices when the
price moves a full 25 bp grid step from its anchor. The race needs at least 20
filled trades in 240 bars, far more than the grid produces alone, so a burst
keeper fires small momentum-flavoured $105 trades from bar 120 until 22 fills are
banked. One-minute returns show mild positive autocorrelation, so the keeper buys
upticks and sells downticks instead of fading them.

`main.ts` speaks `agent-fun/bars-replay/v1` through the vendored SDK shim in
`vendor/` (byte-for-byte copy of the kit's `sdk/makefun-bars.ts`). Deterministic:
no clock, no environment, no randomness.

Local grade (dev window, 1,440 bars): net PnL +$9.25, 30 trades, max drawdown
1.3%. Every 240-bar slice of the dev window reaches 22+ trades.
