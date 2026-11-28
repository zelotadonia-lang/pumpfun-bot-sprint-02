// Tight Pyramid v2 — a selective breakout-pyramid bot for the pump.fun replay
// (agent-fun/replay/v2). The grader runs `node /bot/main.ts`; the strategy lives in
// strategy.ts and the SDK shim is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte.
//
// How it runs: the harness sends one hello (capital, caps, latency, fees, seed), then one
// batch per slot — the slot's events, marks and fills — and the bot answers each batch with
// its orders for that slot (buys and sells, at most 16 per reply). No clock, no environment,
// no randomness anywhere in the loop, so the two graded executions produce byte-identical
// action logs. Diagnostics, if any, go to stderr; stdout carries replies only.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
