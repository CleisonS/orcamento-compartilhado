export const securityTypes = ['Ação', 'FII', 'BDR', 'ETF'];
export const payoutTypes = ['Dividendo', 'Rendimento', 'JCP'];
export const validSymbol = symbol => /^[A-Z0-9]{4}\d{1,2}$/.test(symbol);

export function investmentPositions(entries) {
  const positions = new Map();
  for (const entry of [...entries].sort((a, b) => a.date.localeCompare(b.date))) {
    if (entry.kind === 'income') continue;
    if (!positions.has(entry.symbol)) positions.set(entry.symbol, { symbol: entry.symbol, type: entry.type, quantity: 0, cost: 0, realized: 0 });
    const position = positions.get(entry.symbol);
    if (entry.kind === 'buy') {
      position.quantity += entry.quantity;
      position.cost += entry.amount;
    } else {
      if (entry.quantity > position.quantity) throw new Error('A venda excede a quantidade disponível na data informada.');
      const numerator = BigInt(position.cost) * BigInt(entry.quantity);
      const divisor = BigInt(position.quantity);
      const basis = Number((numerator + divisor / 2n) / divisor);
      position.realized += entry.amount - basis;
      position.cost -= basis;
      position.quantity -= entry.quantity;
    }
  }
  return [...positions.values()];
}

export async function marketQuote({ symbol, type }, apiKey) {
  const sampleFund = !apiKey && type === 'FII' && ['HGLG11', 'MXRF11'].includes(symbol);
  const path = sampleFund ? `v2/fii/historical?symbols=${symbol}` : type === 'FII' ? `quote/${symbol}` : `v2/stocks/quote?symbols=${symbol}`;
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const response = await fetch(`https://brapi.dev/api/${path}`, { headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) return null;
  const payload = await response.json();
  const fund = payload.fiis?.find(item => item.symbol === symbol);
  const closing = fund?.historicalDataPrice?.reduce((latest, item) => Number.isFinite(item.date) && Number.isFinite(item.close) && item.close > 0 && (!latest || item.date > latest.date) ? item : latest, null);
  const result = payload.results?.find(item => item.symbol === symbol);
  const stock = type === 'FII' ? result : result?.data;
  if (!sampleFund && stock?.currency !== 'BRL') return null;
  const price = sampleFund ? closing?.close : stock?.regularMarketPrice;
  const time = sampleFund ? closing?.date * 1000 : Date.parse(stock?.regularMarketTime);
  if (!Number.isFinite(price) || price <= 0 || price > 10_000_000 || !Number.isFinite(time)) return null;
  return { cents: Math.round(price * 100), time, source: 'brapi' };
}
