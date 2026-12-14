// NeutronTrader - order book depth: normalizes each exchange's book and measures what a buy of a given size would do
// to the price. Used to keep the listing sniper out of books too thin for its size.

const num = (v) => {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : NaN;
};

function levels(side) {
  if (!Array.isArray(side)) return [];
  return side
    .map((l) => (Array.isArray(l) ? [num(l[0]), num(l[1])] : [num(l && l.price), num(l && (l.size ?? l.quantity ?? l.qty))]))
    .filter(([p, q]) => p > 0 && q > 0);
}

// One book shape for Binance ({bids, asks}), OKX ([{bids, asks}]), Coinbase ({pricebook}), Kraken ({PAIR: {...}})
// and Bybit ({b, a}): bids best first (descending), asks best first (ascending). Null when nothing is usable.
function normalizeBook(raw) {
  let b = raw;
  if (Array.isArray(b)) b = b[0];
  if (b && b.pricebook) b = b.pricebook;
  if (b && b.result) b = b.result;
  if (b && !b.bids && !b.b && !b.asks && !b.a && typeof b === 'object') {
    const key = Object.keys(b).find((k) => b[k] && (b[k].bids || b[k].asks));
    if (key) b = b[key];
  }
  if (!b || typeof b !== 'object') return null;
  const bids = levels(b.bids || b.b).sort((x, y) => y[0] - x[0]);
  const asks = levels(b.asks || b.a).sort((x, y) => x[0] - y[0]);
  return bids.length || asks.length ? { bids, asks } : null;
}

// What buying `sizeQuote` (quote currency) off the asks does: average fill, last price touched and how far each sits
// above the best ask. `filled` is false when the book runs out first.
function buyImpact(book, sizeQuote) {
  const best = book.asks[0] && book.asks[0][0];
  if (!best || !(sizeQuote > 0)) return null;
  let left = sizeQuote;
  let qty = 0;
  let last = best;
  for (const [p, q] of book.asks) {
    const take = Math.min(left, p * q);
    qty += take / p;
    left -= take;
    last = p;
    if (left <= 1e-12) break;
  }
  const spent = sizeQuote - left;
  const avg = qty > 0 ? spent / qty : best;
  return { bestAsk: best, avgPrice: avg, lastPrice: last, slippagePct: (avg / best - 1) * 100, movePct: (last / best - 1) * 100, filled: left <= 1e-9 };
}

// Quote resting on the asks within `pct` percent above the best ask.
function askDepth(book, pct) {
  const best = book.asks[0] && book.asks[0][0];
  if (!best) return 0;
  const cap = best * (1 + pct / 100);
  return book.asks.filter(([p]) => p <= cap).reduce((s, [p, q]) => s + p * q, 0);
}

// The sniper's go / no-go on a book: the size must fill, at no more than maxSlippagePct average slippage, against
// at least minDepthQuote resting within depthPct of the best ask.
function depthGate(raw, { sizeQuote, maxSlippagePct = 2, depthPct = 2, minDepthQuote = 0 }) {
  const book = normalizeBook(raw);
  if (!book || !book.asks.length) return { ok: false, reason: 'no asks in the book yet' };
  const impact = buyImpact(book, sizeQuote);
  const depth = askDepth(book, depthPct);
  const out = { depthQuote: depth, ...impact };
  if (!impact.filled) return { ...out, ok: false, reason: `book too thin: ${sizeQuote} does not fill` };
  if (impact.slippagePct > maxSlippagePct) return { ...out, ok: false, reason: `slippage ${impact.slippagePct.toFixed(2)}% > ${maxSlippagePct}%` };
  if (depth < minDepthQuote) return { ...out, ok: false, reason: `depth ${depth.toFixed(0)} within ${depthPct}% < ${minDepthQuote}` };
  return { ...out, ok: true, reason: null };
}

module.exports = { normalizeBook, buyImpact, askDepth, depthGate };
