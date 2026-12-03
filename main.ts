import { runBars } from './vendor/makefun-bars.ts';
import type { OrderInput } from './vendor/makefun-bars.ts';

const SYMS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];
const MIC = 1_000_000n;
const RESERVE = 42n * MIC;
const SLEEVE = 748n * MIC;
const LEG = 96n * MIC;
const PACER = 6n * MIC;
const START_BAR = 40;
const ROTATE_EVERY = 210;
const MOM_BARS = 105;
const TP_BPS = 240n;
const SL_BPS = -160n;
const COOLDOWN = 60;
const EXIT_BAR = 1338;
const PACER_START = 120;
const PACER_EVERY = 45;
const PACER_UNTIL_TRADES = 26;

interface Leg {
  selected: boolean;
  target: bigint;
  spent: bigint;
  entry: bigint | null;
  cooldownUntil: number;
  exiting: boolean;
}

const legs = new Map<string, Leg>();
for (const s of SYMS) legs.set(s, { selected: false, target: 0n, spent: 0n, entry: null, cooldownUntil: -1, exiting: false });
const history = new Map<string, bigint[]>();
for (const s of SYMS) history.set(s, []);
let pacerQty = 0n;
let filledTrades = 0;
let counter = 0;

function momentumBps(sym: string): bigint | null {
  const arr = history.get(sym)!;
  if (arr.length < 2) return null;
  const now = arr[arr.length - 1]!;
  const ago = arr.length > MOM_BARS ? arr[arr.length - 1 - MOM_BARS]! : arr[0]!;
  if (ago <= 0n) return null;
  return ((now - ago) * 10_000n) / ago;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const arr = history.get(bar.symbol);
      if (arr) arr.push(BigInt(bar.c));
    }
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      filledTrades += 1;
      const id = fill.client_id;
      if (id.startsWith('m')) {
        const leg = legs.get(fill.symbol);
        if (leg) leg.spent += BigInt(fill.notional_quote_units);
      } else if (id.startsWith('p')) {
        pacerQty += BigInt(fill.qty);
      } else if (id.startsWith('q')) {
        pacerQty -= BigInt(fill.qty);
        if (pacerQty < 0n) pacerQty = 0n;
      }
    }
    if (state.warmingUp) return [];
    const i = state.seq - state.warmupBars;
    const orders: OrderInput[] = [];
    const plannedCash = { v: 0n };
    const plannedBuy = new Map<string, bigint>();
    const soldThisBar = new Set<string>();

    const sellQty = (sym: string, qty: bigint, prefix: string) => {
      if (qty <= 0n) return;
      const held = state.positions.get(sym)?.qty ?? 0n;
      if (qty > held) qty = held;
      if (qty <= 0n) return;
      const value = state.value(sym, qty);
      if (value < MIC && qty !== held) return;
      counter += 1;
      orders.push({ side: 'sell', symbol: sym, qty, max_slippage_bps: 120, client_id: `${prefix}${counter}` });
      soldThisBar.add(sym);
    };
    const buyAmt = (sym: string, amount: bigint, prefix: string, floor: bigint) => {
      const room = state.weightRoom(sym) - (plannedBuy.get(sym) ?? 0n);
      const cashRoom = state.cash - floor - plannedCash.v;
      let amt = amount;
      if (amt > room) amt = room;
      if (amt > cashRoom) amt = cashRoom;
      if (amt < MIC) return 0n;
      counter += 1;
      orders.push({ side: 'buy', symbol: sym, notional_quote_units: amt, max_slippage_bps: 60, client_id: `${prefix}${counter}` });
      plannedCash.v += amt;
      plannedBuy.set(sym, (plannedBuy.get(sym) ?? 0n) + amt);
      return amt;
    };

    if (i >= EXIT_BAR) {
      for (const sym of SYMS) {
        const held = state.positions.get(sym)?.qty ?? 0n;
        if (held > 0n) sellQty(sym, held, 'x');
      }
      return orders;
    }

    if (i >= START_BAR && (i - START_BAR) % ROTATE_EVERY === 0) {
      const scored = SYMS
        .map((sym, idx) => ({ sym, idx, mom: momentumBps(sym) }))
        .filter((r) => r.mom !== null && r.mom > 0n)
        .sort((a, b) => (a.mom! === b.mom! ? a.idx - b.idx : a.mom! > b.mom! ? -1 : 1))
        .slice(0, 2);
      const chosen = new Set(scored.map((r) => r.sym));
      for (const sym of SYMS) {
        const leg = legs.get(sym)!;
        if (chosen.has(sym)) {
          if (!leg.selected) {
            leg.spent = 0n;
            leg.entry = null;
          }
          leg.selected = true;
          leg.target = SLEEVE / BigInt(scored.length);
        } else {
          leg.selected = false;
          leg.target = 0n;
        }
      }
    }

    for (const sym of SYMS) {
      const leg = legs.get(sym)!;
      const held = state.positions.get(sym)?.qty ?? 0n;
      const mainQty = sym === 'SPYX' ? held - pacerQty : held;
      if (mainQty <= 0n) {
        leg.exiting = false;
        continue;
      }
      if (leg.exiting) {
        sellQty(sym, mainQty, 'x');
        continue;
      }
      if (!leg.selected) {
        sellQty(sym, mainQty, 'x');
        leg.spent = 0n;
        leg.entry = null;
        continue;
      }
      const close = state.close(sym);
      if (close !== null && leg.entry !== null && leg.entry > 0n) {
        const gainBps = ((close - leg.entry) * 10_000n) / leg.entry;
        if (gainBps >= TP_BPS || gainBps <= SL_BPS) {
          sellQty(sym, mainQty, 'x');
          leg.spent = 0n;
          leg.entry = null;
          leg.exiting = true;
          leg.cooldownUntil = i + COOLDOWN;
        }
      }
    }

    if (i >= START_BAR) {
      for (const sym of SYMS) {
        const leg = legs.get(sym)!;
        if (!leg.selected || leg.exiting || i < leg.cooldownUntil) continue;
        if (soldThisBar.has(sym)) continue;
        const remaining = leg.target - leg.spent;
        if (remaining < MIC) continue;
        const room = state.weightRoom(sym) - (plannedBuy.get(sym) ?? 0n);
        if (room < 20n * MIC) continue;
        const chunk = remaining < LEG ? remaining : LEG;
        const close = state.close(sym);
        if (close === null) continue;
        const sent = buyAmt(sym, chunk, 'm', RESERVE);
        if (sent > 0n && leg.entry === null) leg.entry = close;
      }
    }

    if (i >= PACER_START && (i - PACER_START) % PACER_EVERY === 0 && filledTrades < PACER_UNTIL_TRADES) {
      if (pacerQty <= 0n) {
        buyAmt('SPYX', PACER, 'p', 10n * MIC);
      } else {
        sellQty('SPYX', pacerQty, 'q');
      }
    }

    return orders;
  },
});
