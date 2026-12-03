# stocks-race-24h-b227

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b227/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b227/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Rotation bot for NVDAX, QQQX, SPYX and TSLAX. From bar 40 it re-ranks the
four symbols every 210 bars by 105-bar momentum, holds the top two with
positive momentum in equal slices of a 748 USDC sleeve (42 USDC reserve,
50% weight cap respected via weightRoom), stages each leg in 96 USDC
chunks, takes profit at +240 bps, stops at -160 bps, cools down 60 bars
after an exit, and flattens from bar 1338. A 6 USDC SPYX pacer flips
every 45 bars from bar 120 until 26 trades have filled. Buy slippage
cap is 60 bps, sell cap 120 bps; all amounts are BigInt quote units.
