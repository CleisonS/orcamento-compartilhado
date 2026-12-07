export const categories = ['Salário', 'Aporte ao orçamento', 'Outras entradas', 'Moradia', 'Alimentação', 'Transporte', 'Saúde', 'Lazer', 'Compras', 'Assinaturas', 'Educação', 'Outros'];
export const methods = ['Pix', 'Débito', 'Boleto', 'Dinheiro', 'Transferência', 'Outro'];

export function today() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

export function dateValid(value) {
  return typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value) &&
    !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export function monthValid(value) {
  return typeof value === 'string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(value);
}

export function monthOffset(month, offset) {
  const [year, index] = month.split('-').map(Number);
  return new Date(Date.UTC(year, index - 1 + offset, 1)).toISOString().slice(0, 7);
}

export function monthDay(month, day) {
  const [year, index] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, index, 0)).getUTCDate();
  return `${month}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

export function firstInvoice(date, card) {
  const month = date.slice(0, 7);
  const closesInPreviousMonth = card.closeDay >= card.dueDay;
  const closed = date > monthDay(month, card.closeDay);
  return monthOffset(month, Number(closesInPreviousMonth) + Number(closed));
}

export function installments(entry) {
  const base = Math.floor(entry.amount / entry.parts);
  const remainder = entry.amount % entry.parts;
  return Array.from({ length: entry.parts }, (_, index) => ({
    entryId: entry.id, description: entry.description, category: entry.category, date: entry.date,
    month: monthOffset(entry.invoice, index), part: index + 1, parts: entry.parts,
    amount: base + Number(index < remainder), importInstallment: entry.importInstallment
  }));
}

export function invoices(entries, cards) {
  const grouped = new Map();
  function invoice(cardId, month) {
    const key = `${cardId}/${month}`;
    const card = cards.find(item => item.id === cardId);
    if (!grouped.has(key)) grouped.set(key, {
      key, cardId, month, due: monthDay(month, card.dueDay), total: 0, paid: 0, items: [], payments: []
    });
    return grouped.get(key);
  }
  for (const entry of entries) {
    if (entry.type === 'credit') {
      for (const item of installments(entry)) {
        const target = invoice(entry.cardId, item.month);
        target.total += item.amount;
        target.items.push(item);
      }
    }
    if (entry.type === 'refund' && entry.cardId) {
      const target = invoice(entry.cardId, entry.invoice);
      target.total -= entry.amount;
      target.items.push({ entryId: entry.id, date: entry.date, description: entry.description, category: entry.category, amount: -entry.amount });
    }
    if (entry.type === 'payment') {
      const target = invoice(entry.cardId, entry.invoice);
      target.paid += entry.amount;
      target.payments.push(entry);
    }
  }
  const credit = new Map();
  return [...grouped.values()].sort((a, b) => a.due.localeCompare(b.due)).map(item => {
    const carriedCredit = credit.get(item.cardId) || 0;
    const net = item.total - item.paid - carriedCredit;
    const nextCredit = Math.max(0, -net);
    credit.set(item.cardId, nextCredit);
    return { ...item, carriedCredit, nextCredit, outstanding: Math.max(0, net) };
  });
}

export function cashEffect(entry) {
  if (entry.type === 'income' || (entry.type === 'refund' && !entry.cardId)) return { date: entry.date, amount: entry.amount };
  if (entry.type === 'expense' || entry.type === 'payment') return { date: entry.date, amount: -entry.amount };
  if (entry.type === 'bill' && entry.paidDate) return { date: entry.paidDate, amount: -entry.amount };
  return null;
}

export function summarize({ entries, cards, opening }, month, current = today()) {
  const flows = entries.map(cashEffect).filter(Boolean);
  const thisMonth = flows.filter(flow => flow.date.startsWith(month));
  const asOf = month < current.slice(0, 7) ? monthDay(month, 31) : current;
  const balance = asOf < opening.date ? null : opening.amount + flows.filter(flow => flow.date >= opening.date && flow.date <= asOf).reduce((sum, flow) => sum + flow.amount, 0);
  const balanceSeries = [];
  const firstDay = `${month}-01` < opening.date ? opening.date : `${month}-01`;
  if (firstDay.startsWith(month) && firstDay <= asOf) {
    const amountsByDay = new Map();
    let running = opening.amount;
    for (const flow of flows) {
      if (flow.date < opening.date || flow.date > asOf) continue;
      if (flow.date < firstDay) running += flow.amount;
      else amountsByDay.set(flow.date, (amountsByDay.get(flow.date) || 0) + flow.amount);
    }
    balanceSeries.push({ date: firstDay, amount: running });
    for (let day = Number(firstDay.slice(-2)); day <= Number(asOf.slice(-2)); day++) {
      const key = monthDay(month, day);
      running += amountsByDay.get(key) || 0;
      balanceSeries.push({ date: key, amount: running });
    }
  }
  const committedBills = entries.filter(item => item.type === 'bill' && item.date.slice(0, 7) <= month && (!item.paidDate || (month < current.slice(0, 7) && item.paidDate > asOf)));
  const invoiceList = invoices(entries, cards);
  const reportInvoices = month < current.slice(0, 7) ? invoices(entries.filter(item => item.date <= asOf), cards) : invoiceList;
  const openInvoices = reportInvoices.filter(item => item.month <= month && item.outstanding > 0);
  const committedInvoices = openInvoices.reduce((sum, item) => sum + item.outstanding, 0);
  const commitments = committedBills.reduce((sum, item) => sum + item.amount, 0) + committedInvoices;
  const spending = new Map();
  function add(category, amount) { spending.set(category, (spending.get(category) ?? 0) + amount); }
  for (const entry of entries) {
    if ((entry.type === 'expense' || entry.type === 'bill') && entry.date.startsWith(month)) add(entry.category, entry.amount);
    if (entry.type === 'refund' && !entry.cardId && entry.date.startsWith(month)) add(entry.category, -entry.amount);
  }
  for (const item of invoiceList.filter(item => item.month === month)) {
    for (const line of item.items) add(line.category, line.amount);
  }
  const inflows = new Map();
  for (const entry of entries) {
    const flow = cashEffect(entry);
    if (flow?.amount > 0 && flow.date.startsWith(month)) {
      const label = entry.type === 'refund' ? 'Estornos recebidos' : entry.category;
      inflows.set(label, (inflows.get(label) || 0) + flow.amount);
    }
  }
  return {
    balance, balanceSeries, commitments, projected: balance === null ? null : balance - commitments,
    income: thisMonth.filter(flow => flow.amount > 0).reduce((sum, flow) => sum + flow.amount, 0),
    outflow: -thisMonth.filter(flow => flow.amount < 0).reduce((sum, flow) => sum + flow.amount, 0),
    inflows: [...inflows], spending: [...spending].sort((a, b) => b[1] - a[1]), invoiceList, openBills: committedBills, openInvoices,
    openInvoicesThisMonth: reportInvoices.filter(item => item.month === month).reduce((sum, item) => sum + item.outstanding, 0)
  };
}
