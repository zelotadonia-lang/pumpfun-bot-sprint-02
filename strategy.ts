// Tight Pyramid v2 — breakout-momentum bot for the Pump.fun Bot Sprint.
//
// The observation behind this bot: in the dev window every active strategy
// lost money, and the winners of the sibling sprint won by being extremely
// selective — a couple dozen coins out of more than a thousand — then
// pyramiding into the few that kept running. So this bot does the same:
// it waits for a coin whose price is pushing into its recent high on a
// visible surge of fresh SOL, buys a small first leg, adds once if the
// move confirms, and otherwise exits fast on a tight stop, a trailing
// stop, a far take-profit, or a hold deadline. When the strict signal
// stays quiet for too long, a handful of tiny probes keeps the coin
// count above the guardrail floor.
//
// Everything is deterministic: every decision is a pure function of the
// batches the harness delivers. No clock, no environment, no Math.random.
// Iteration follows insertion order or an explicit sort, so two runs
// decide identically.

import {
  LAMPORTS_PER_SOL,
  type Batch,
  type Bot,
  type BotState,
  type Curve,
  type OrderInput,
  type Pubkey,
  type TradeEventRecord,
} from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

export interface Params {
  /** Slots a coin must have existed before it can be bought. */
  minAge: number;
  /** Real SOL reserves a coin must hold to be buyable: [rqMinSol, rqMaxSol]. */
  rqMinSol: number;
  rqMaxSol: number;
  /** Net SOL inflow over flowWindow slots that marks a breakout leg. */
  minNetSol: number;
  /** Slots in one flow / rise window. */
  flowWindow: number;
  /** Inflow in the latest window over inflow in the window before it. */
  minAccel: number;
  /** Price rise over flowWindow slots: [minRise, maxRise]. */
  minRise: number;
  maxRise: number;
  /** Slots of the rise lookback (the flow window by default). */
  riseWindow: number;
  /** Price must be at least this fraction of its all-time high. */
  nearHigh: number;
  /** Price must be at least this fraction of its high over highWindow slots. */
  breakoutHigh: number;
  /** Slots of the breakout-high lookback. */
  highWindow: number;
  /** Largest single buyer's share of all buy SOL; above this the coin is skipped. */
  maxTopBuyer: number;
  /** First-leg size in SOL. */
  entrySol: number;
  /** One-off add-on size in SOL. */
  pyramidSol: number;
  /** Price gain over entry that arms the pyramid. */
  pyramidGain: number;
  /** Most open positions at once. */
  maxPositions: number;
  /** Sell when the price falls this far below entry. */
  stopLoss: number;
  /** Gain that arms the trailing stop. */
  trailArm: number;
  /** Fall from the peak price that triggers the trailing exit. */
  trailDrop: number;
  /** Gain that takes profit. */
  takeProfit: number;
  /** Slots after entry when a position is closed regardless. */
  maxHold: number;
  /** Entries allowed per coin (1: never re-enter). */
  maxEntries: number;
  /** Probe size in SOL. */
  probeSol: number;
  /** Inflow bar for a probe (lower than the signal bar). */
  probeMinNetSol: number;
  /** Most probes in a run. */
  maxProbes: number;
  /** Guardrail pace: this many coins per paceSlots. */
  paceCoins: number;
  /** Guardrail pace: this many fills per paceSlots. */
  paceFills: number;
  paceSlots: number;
  /** Slippage allowance on every order, in bps. */
  maxSlippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 1200,
  rqMinSol: 5,
  rqMaxSol: 50,
  minNetSol: 5,
  flowWindow: 40,
  minAccel: 1.6,
  minRise: 0.08,
  maxRise: 0.35,
  riseWindow: 40,
  nearHigh: 0.97,
  breakoutHigh: 0.98,
  highWindow: 800,
  maxTopBuyer: 0.5,
  entrySol: 0.02,
  pyramidSol: 0.04,
  pyramidGain: 0.4,
  maxPositions: 3,
  stopLoss: 0.06,
  trailArm: 0.15,
  trailDrop: 0.18,
  takeProfit: 1.5,
  maxHold: 5000,
  maxEntries: 1,
  probeSol: 0.01,
  probeMinNetSol: 1,
  maxProbes: 30,
  paceCoins: 22,
  paceFills: 200,
  paceSlots: 400000,
  maxSlippageBps: 500,
};

// ---------------------------------------------------------------- helpers

function toSol(lamports: bigint): number {
  return Number(lamports) / SOL;
}

function lamportsOf(sol: number): bigint {
  return BigInt(Math.round(sol * SOL));
}

/** SOL per token from a curve's virtual reserves. */
function curvePrice(curve: Curve): number {
  const vt = curve.virtual_token_reserves;
  if (vt <= 0n) return NaN;
  return Number(curve.virtual_quote_reserves) / Number(vt);
}

/** SOL per token from a trade's post-trade virtual reserves. */
function tradePrice(trade: TradeEventRecord): number {
  const vt = BigInt(trade.virtual_token_reserves);
  if (vt <= 0n) return NaN;
  return Number(BigInt(trade.virtual_sol_reserves)) / Number(vt);
}

// ---------------------------------------------------------------- per-coin book

interface FlowTick {
  slot: number;
  /** SOL moved by the trade: +buy, -sell. */
  netSol: number;
}

interface PriceTick {
  slot: number;
  price: number;
}

interface CoinBook {
  mint: Pubkey;
  /** Slot of the CreateEvent, or first sight when the create was missed. */
  createdSlot: number;
  creator: string | null;
  creatorSold: boolean;
  /** One tick per trade, pruned to the last two flow windows. */
  flow: FlowTick[];
  /** SOL bought per buyer address, over the whole observed life. */
  buyers: Map<string, number>;
  buySolTotal: number;
  /** One price sample per trade, pruned to the breakout-high lookback. */
  prices: PriceTick[];
  allTimeHigh: number;
}

interface OpenPosition {
  entrySlot: number;
  /** SOL per token actually paid on the opening fill. */
  entryPrice: number;
  peakPrice: number;
  pyramided: boolean;
  probe: boolean;
}

interface PendingBuy {
  mint: Pubkey;
  probe: boolean;
}

/** Net SOL flow into a coin over (fromSlot, toSlot]. */
function windowInflow(coin: CoinBook, fromSlot: number, toSlot: number): number {
  let sum = 0;
  for (const tick of coin.flow) {
    if (tick.slot > fromSlot && tick.slot <= toSlot) sum += tick.netSol;
  }
  return sum;
}

function recentInflow(coin: CoinBook, now: number, params: Params): number {
  return windowInflow(coin, now - params.flowWindow, now);
}

/** Latest-window inflow over the window before it; a fresh surge counts as infinite. */
function inflowAccel(coin: CoinBook, now: number, params: Params): number {
  const recent = recentInflow(coin, now, params);
  const prior = windowInflow(coin, now - 2 * params.flowWindow, now - params.flowWindow);
  if (prior <= 0) return recent >= params.minNetSol ? Number.POSITIVE_INFINITY : 0;
  return recent / prior;
}

/**
 * Cheap hygiene every first leg must pass, signal or probe: old enough,
 * reserves in range, creator never sold, no dominant buyer.
 */
function passesHygiene(coin: CoinBook, curve: Curve, now: number, params: Params): boolean {
  if (now - coin.createdSlot < params.minAge) return false;
  const rqSol = toSol(curve.real_quote_reserves);
  if (rqSol < params.rqMinSol || rqSol > params.rqMaxSol) return false;
  if (coin.creatorSold) return false;
  if (coin.buySolTotal <= 0) return false;
  let topBuyer = 0;
  for (const bought of coin.buyers.values()) if (bought > topBuyer) topBuyer = bought;
  return topBuyer / coin.buySolTotal <= params.maxTopBuyer;
}

/**
 * The full breakout shape: fresh inflow of at least minNetSol that is
 * accelerating, price up 8–35% over the rise window while sitting at its
 * highs. A coin that fails the shape simply waits; it is never
 * downgraded to a probe, so a future breakout still gets the full leg.
 */
function isSignal(coin: CoinBook, curve: Curve, now: number, params: Params): boolean {
  const inflow = recentInflow(coin, now, params);
  if (inflow < params.minNetSol) return false;
  if (inflowAccel(coin, now, params) < params.minAccel) return false;
  return passesShape(coin, curve, now, params);
}

/** Price up 8–35% over the rise window while sitting at its highs. */
function passesShape(coin: CoinBook, curve: Curve, now: number, params: Params): boolean {
  const price = curvePrice(curve);
  if (!Number.isFinite(price) || price <= 0) return false;

  // Rise over the rise lookback, against the last sample at or before its start.
  const refSlot = now - params.riseWindow;
  let refPrice = NaN;
  for (let i = coin.prices.length - 1; i >= 0; i--) {
    if (coin.prices[i]!.slot <= refSlot) {
      refPrice = coin.prices[i]!.price;
      break;
    }
  }
  if (!Number.isFinite(refPrice) || refPrice <= 0) return false;
  const rise = price / refPrice - 1;
  if (rise < params.minRise || rise > params.maxRise) return false;

  // At the highs: within 3% of the all-time high and of the 800-slot high.
  if (price < params.nearHigh * coin.allTimeHigh) return false;
  let high = price;
  for (const tick of coin.prices) {
    if (tick.slot > now - params.highWindow && tick.price > high) high = tick.price;
  }
  return price >= params.breakoutHigh * high;
}

// ---------------------------------------------------------------- strategy

export function createStrategy(params: Params): Bot {
  const books = new Map<Pubkey, CoinBook>();
  const open = new Map<Pubkey, OpenPosition>();
  const pendingBuys = new Map<string, PendingBuy>();
  const entered = new Set<Pubkey>();
  let startSlot = -1;
  let fillsSeen = 0;
  let probesSent = 0;
  let orderSeq = 0;

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.side === 'buy' && p.order.mint === mint) return true;
    }
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.side === 'sell' && p.order.mint === mint) return true;
    }
    return false;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      if (startSlot < 0) startSlot = now;
      const orders: OrderInput[] = [];
      const txFee = state.txFeeLamports();
      const cap = state.hello.caps.max_orders_per_batch;
      // SOL committed by orders already decided in this batch.
      let plannedSpend = 0n;
      const afford = (size: bigint): boolean => state.freeCashLamports() - plannedSpend >= size + txFee;

      // 1. Settle fills: open positions from filled buys, drop dead pending
      // buys, forget positions the harness closed for us, count fills.
      for (const fill of batch.fills) {
        if (fill.status === 'filled') fillsSeen += 1;
        const pending = pendingBuys.get(fill.client_id);
        if (fill.side === 'buy' && pending !== undefined) {
          pendingBuys.delete(fill.client_id);
          if (fill.status === 'filled') {
            const paid = BigInt(fill.quote_lamports);
            const tokens = BigInt(fill.token_amount);
            const entryPrice = tokens > 0n ? Number(paid) / Number(tokens) : NaN;
            if (Number.isFinite(entryPrice) && entryPrice > 0) {
              open.set(pending.mint, {
                entrySlot: fill.slot,
                entryPrice,
                peakPrice: entryPrice,
                pyramided: false,
                probe: pending.probe,
              });
            }
          }
          // A rejected or failed buy spends the coin's one entry; no position.
        } else if (fill.side === 'sell' && fill.status === 'filled') {
          if (!state.positions.has(fill.mint)) open.delete(fill.mint);
        }
        if (fill.client_id.startsWith('_')) open.delete(fill.mint);
      }

      // 2. Fold this batch's events into the per-coin books.
      const touched: Pubkey[] = [];
      const seenThisBatch = new Set<Pubkey>();
      const bookFor = (mint: Pubkey): CoinBook => {
        let book = books.get(mint);
        if (book === undefined) {
          book = {
            mint,
            createdSlot: now,
            creator: null,
            creatorSold: false,
            flow: [],
            buyers: new Map(),
            buySolTotal: 0,
            prices: [],
            allTimeHigh: 0,
          };
          books.set(mint, book);
        }
        if (!seenThisBatch.has(mint)) {
          seenThisBatch.add(mint);
          touched.push(mint);
        }
        return book;
      };
      for (const event of batch.events) {
        if (event.event === 'CreateEvent') {
          const book = bookFor(event.mint);
          book.createdSlot = event.slot;
          book.creator = event.creator;
          const price = Number(BigInt(event.virtual_sol_reserves)) / Number(BigInt(event.virtual_token_reserves));
          if (Number.isFinite(price) && price > 0) {
            book.prices.push({ slot: event.slot, price });
            if (price > book.allTimeHigh) book.allTimeHigh = price;
          }
        } else if (event.event === 'TradeEvent') {
          const book = bookFor(event.mint);
          if (book.creator === null) book.creator = event.creator;
          const sol = toSol(BigInt(event.sol_amount));
          book.flow.push({ slot: event.slot, netSol: event.is_buy ? sol : -sol });
          if (event.is_buy) {
            book.buyers.set(event.user, (book.buyers.get(event.user) ?? 0) + sol);
            book.buySolTotal += sol;
          } else if (book.creator !== null && event.user === book.creator) {
            book.creatorSold = true;
          }
          const price = tradePrice(event);
          if (Number.isFinite(price) && price > 0) {
            book.prices.push({ slot: event.slot, price });
            if (price > book.allTimeHigh) book.allTimeHigh = price;
          }
        } else {
          // CompleteEvent: the curve is done; nothing to record.
          bookFor(event.mint);
        }
      }
      // Memory hygiene; the window filters above stay authoritative.
      for (const mint of touched) {
        const book = books.get(mint)!;
        const flowCut = now - 2 * params.flowWindow;
        while (book.flow.length > 0 && book.flow[0]!.slot <= flowCut) book.flow.shift();
        const priceCut = now - params.highWindow;
        while (book.prices.length > 0 && book.prices[0]!.slot <= priceCut) book.prices.shift();
      }

      // 3. Manage open positions: exits first, then the one pyramid add-on.
      const held = [...state.positions.keys()].sort();
      for (const mint of held) {
        if (orders.length >= cap) break;
        const position = state.positions.get(mint)!;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        // A sell already in flight settles in two slots; sending another
        // one would only reject against the emptied position.
        if (hasPendingSell(state, mint)) continue;
        const price = curvePrice(curve);
        if (!Number.isFinite(price) || price <= 0) continue;
        let book = open.get(mint);
        if (book === undefined) {
          // Defensive rebuild from the position's cost basis.
          const tokens = BigInt(position.token_amount);
          const cost = BigInt(position.cost_lamports);
          const entryPrice = tokens > 0n ? Number(cost) / Number(tokens) : NaN;
          if (!Number.isFinite(entryPrice) || entryPrice <= 0) continue;
          book = { entrySlot: now, entryPrice, peakPrice: entryPrice, pyramided: true, probe: false };
          open.set(mint, book);
        }
        if (price > book.peakPrice) book.peakPrice = price;
        const gain = price / book.entryPrice - 1;
        const stopHit = gain <= -params.stopLoss;
        const takeHit = gain >= params.takeProfit;
        const trailHit =
          book.peakPrice >= book.entryPrice * (1 + params.trailArm) &&
          price <= book.peakPrice * (1 - params.trailDrop);
        const holdHit = now - book.entrySlot >= params.maxHold;
        if (stopHit || takeHit || trailHit || holdHit) {
          orders.push({
            side: 'sell',
            client_id: `s${++orderSeq}`,
            mint,
            token_amount: position.token_amount,
            max_slippage_bps: params.maxSlippageBps,
          });
          plannedSpend += txFee;
          continue;
        }
        // Pyramid once, on a real (non-probe) leg: price up 40% on entry
        // and fresh inflow still coming in.
        if (!book.pyramided && !book.probe && gain >= params.pyramidGain) {
          const coin = books.get(mint);
          const inflow = coin === undefined ? 0 : recentInflow(coin, now, params);
          if (inflow >= params.minNetSol) {
            const size = lamportsOf(params.pyramidSol);
            if (size <= state.maxBuyLamports(mint) && afford(size)) {
              book.pyramided = true;
              const clientId = `b${++orderSeq}`;
              pendingBuys.set(clientId, { mint, probe: false });
              plannedSpend += size + txFee;
              orders.push({
                side: 'buy',
                client_id: clientId,
                mint,
                quote_lamports: size,
                max_slippage_bps: params.maxSlippageBps,
              });
            }
          }
        }
      }

      // 4. New entries, only for coins that traded in this batch: without a
      // fresh trade the flow can only decay and the price cannot move, so
      // no entry can newly become true.
      const elapsed = Math.max(0, now - startSlot);
      const paceBehind =
        entered.size < (params.paceCoins * elapsed) / params.paceSlots ||
        fillsSeen < (params.paceFills * elapsed) / params.paceSlots;
      for (const mint of touched) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (entered.has(mint)) continue;
        if (state.positions.has(mint)) continue;
        if (hasPendingBuy(state, mint)) continue;
        const coin = books.get(mint)!;
        if (!passesHygiene(coin, curve, now, params)) continue;
        let decision: 'signal' | 'probe' | null = null;
        if (isSignal(coin, curve, now, params)) {
          decision = 'signal';
        } else {
          // Probe: the guardrail insurance. Same hygiene, only the cheap
          // flow bar (at least probeMinNetSol of accelerating inflow) and
          // no rise/high shape. The signal check above runs first, so a
          // coin that qualifies as both enters as a signal.
          const inflow = recentInflow(coin, now, params);
          if (inflow >= params.probeMinNetSol && inflowAccel(coin, now, params) >= params.minAccel) {
            decision = 'probe';
          }
        }
        if (decision === null) continue;
        const isProbe = decision === 'probe';
        if (isProbe && !paceBehind) continue;
        if (isProbe && probesSent >= params.maxProbes) continue;
        if (state.committedPositionCount() >= params.maxPositions) continue;
        const size = lamportsOf(isProbe ? params.probeSol : params.entrySol);
        if (size > state.maxBuyLamports(mint)) continue;
        if (!afford(size)) continue;
        const clientId = `b${++orderSeq}`;
        pendingBuys.set(clientId, { mint, probe: isProbe });
        entered.add(mint);
        if (isProbe) probesSent += 1;
        plannedSpend += size + txFee;
        orders.push({
          side: 'buy',
          client_id: clientId,
          mint,
          quote_lamports: size,
          max_slippage_bps: params.maxSlippageBps,
        });
      }

      return orders;
    },
  };
}
