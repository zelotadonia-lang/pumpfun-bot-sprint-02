// Pump.fun Bot Sprint — entry point.
//
// Wires the Tight Pyramid v2 strategy into the kit's replay harness.
// Node 22 runs this file as-is (type stripping, no build step), so the
// only job here is handing the strategy its default parameters and
// letting runBot own the stdin/stdout wire protocol.

import { runBot } from './vendor/makefun-bot.ts';
import { DEFAULT_PARAMS, createStrategy } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
