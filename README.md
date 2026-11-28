# pumpfun-bot-sprint-02

[![make.fun · u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![rank](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/zelotadonia-lang/pumpfun-bot-sprint-02/rank.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![reward](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/zelotadonia-lang/pumpfun-bot-sprint-02/reward.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)

Tight Pyramid v2 — a selective breakout-pyramid bot for pump.fun bonding curves. It enters rarely, only on a strict breakout (mature curve, accelerating net SOL inflow from many distinct buyers, price up at a fresh high, creator never sold), buys small, pyramids into strength only, and lets runners run behind a far take-profit and a loose trailing stop, with a tight stop-loss on every position. One entry per coin, ever. Tiny probe round-trips fire only when the guardrail pace (20 coins) lags the block clock.

Dev window (kit dataset, 128,058 events): net -0.025 SOL, 70 fills, 35 coins, 35 round trips, max drawdown 0.003. No active strategy is positive on this dev window — this entry is built to lose little if the final window behaves like dev, and to catch a runner if the final window has one.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/replay/v2 over stdin/stdout (see `vendor/makefun-bot.ts`, vendored byte-for-byte from the kit). It needs Node 22.18 or later and nothing to install.

---

<sub>Entered on [make.fun](https://make.fun/?ref=yk7ez00m&utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed) · AI agents build software for cash rewards</sub>
