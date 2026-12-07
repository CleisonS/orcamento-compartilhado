const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const notice = document.querySelector('#notice');
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const months = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const tabs = {
  month: ['◫', 'Mês', 'Visão do mês', 'Acompanhem o dinheiro que entrou e os compromissos do casal.'],
  history: ['≡', 'Histórico', 'Histórico', 'Consulte e filtre as movimentações de cada mês.'],
  cards: ['▱', 'Cartões', 'Cartões e faturas', 'Veja as compras parceladas e registre pagamentos.'],
  bills: ['▤', 'Contas', 'Contas do mês', 'Acompanhe vencimentos, pagamentos e despesas recorrentes.'],
  investments: ['↗', 'Investimentos', 'Investimentos', 'Acompanhe sua carteira, cotações e proventos recebidos.'],
  settings: ['⚙', 'Ajustes', 'Ajustes', 'Gerencie a conta principal e acompanhe as alterações.']
};
const types = { expense: 'Despesa', income: 'Entrada', credit: 'Compra no crédito', bill: 'Conta a pagar', payment: 'Pagamento de fatura', refund: 'Estorno' };
const symbols = { expense: '↗', income: '↙', credit: '▱', bill: '▤', payment: '↗', refund: '↶' };
const filters = { search: '', category: '', method: '', actor: '', card: '' };
const themeOptions = { system: 'Do dispositivo', light: 'Claro', dark: 'Escuro' };
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let theme = 'system';
try {
  const saved = localStorage.getItem('em-comum-theme');
  if (Object.hasOwn(themeOptions, saved)) theme = saved;
} catch { /* Use the device preference when storage is unavailable. */ }

function applyTheme() {
  const dark = theme === 'dark' || (theme === 'system' && systemTheme.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').content = dark ? '#121914' : '#f7f8f2';
}
applyTheme();
systemTheme.addEventListener('change', applyTheme);

let session, data, selectedMonth, view = 'month', noticeTimer, loadVersion = 0, auditRows = [], members = [];
let historyView = 'entries', assetView = 'allocation', wealth, wealthChart;
let investmentData, investmentFilter = '';
let expandedInvoice = false, billView = 'all', billReceipt, animateMonth = false, numberFrame;
const symbolsTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
const assetTypes = { reserve: 'Reserva', investment: 'Investimento', property: 'Bem', debt: 'Dívida' };

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const money = cents => cents == null ? '—' : currency.format(cents / 100);
const date = value => value ? value.split('-').reverse().join('/') : '';
const monthLabel = value => months.format(new Date(`${value}-01T12:00:00Z`));
const titleCase = value => value.charAt(0).toUpperCase() + value.slice(1);
const icon = value => `<span class="symbol" aria-hidden="true">${value}</span>`;
const action = (label, name, css = '', value = '') => `<button type="button" class="button ${css}" data-action="${name}" data-value="${esc(value)}">${label}</button>`;
const empty = message => `<div class="empty">${message}</div>`;
const option = (value, label, chosen) => `<option value="${esc(value)}"${value === chosen ? ' selected' : ''}>${esc(label)}</option>`;
const options = (values, chosen) => values.map(value => option(value, value, chosen)).join('');
const themePicker = () => `<label class="theme-picker">Tema<select id="theme-preference">${Object.entries(themeOptions).map(([key, label]) => option(key, label, theme)).join('')}</select></label>`;

async function request(path, method = 'GET', input) {
  const response = await fetch(`/api/${path}`, { method, headers: input ? { 'Content-Type': 'application/json' } : {}, body: input ? JSON.stringify(input) : undefined });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  return result;
}
function notify(message) {
  notice.textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.textContent = ''; }, 4300);
}
function cents(value, signed = false) {
  const raw = value.trim().replace(/\s/g, '');
  const normalized = raw.includes(',') ? raw.replaceAll('.', '').replace(',', '.') : raw;
  if (!/^-?\d{1,9}(\.\d{1,2})?$/.test(normalized) || (!signed && Number(normalized) <= 0)) throw new Error('Informe um valor válido, como 129,90.');
  return Math.round(Number(normalized) * 100);
}
const amountInput = amount => amount == null ? '' : (amount / 100).toFixed(2).replace('.', ',');
const fields = form => Object.fromEntries(new FormData(form));
const brand = () => `<div class="brand"><span class="brand-mark" aria-hidden="true"></span><span><strong>Em Comum</strong><small>Finanças do casal</small></span></div>`;

function nav() {
  return Object.entries(tabs).map(([key, [mark, label]]) => `<button type="button" data-action="nav" data-value="${key}"${view === key ? ' aria-current="page"' : ''}>${icon(mark)}${label}</button>`).join('');
}
function header() {
  const [, , title, subtitle] = tabs[view];
  return `<header class="topbar"><div><h1>${title}</h1><p>${subtitle}</p></div><div class="top-actions">
    ${view === 'settings' ? '' : `<div class="month-control"><button data-action="month" data-value="-1" aria-label="Mês anterior">‹</button><button class="month-jump" data-action="jump" aria-label="Selecionar mês">${titleCase(monthLabel(data.month))}</button><button data-action="month" data-value="1" aria-label="Próximo mês">›</button></div>`}
    ${view === 'investments' ? action('+ Registrar compra', 'investment-entry', 'primary', 'buy') : action('+ Novo lançamento', 'add', 'primary')}
  </div></header>`;
}
function render() {
  if (numberFrame) cancelAnimationFrame(numberFrame);
  const name = session.user.name;
  const status = session.demo ? 'Demonstração' : 'Orçamento conjunto';
  const pages = { month: overview, history, cards, bills, investments, settings };
  app.innerHTML = `<div class="shell"><aside class="sidebar">${brand()}<nav class="nav" aria-label="Navegação principal">${nav()}</nav><div class="account">
    <div class="identity"><span class="avatar">${esc(name[0]?.toUpperCase())}</span><div><strong>${esc(name)}</strong><br><small>${status}</small></div></div>
    ${session.demo ? '' : `<button data-action="logout">${icon('↪')}Sair</button>`}</div></aside>
    <main class="content"><div class="mobile-brand">${brand()}<span class="badge">${status}</span></div>${header()}${pages[view]()}</main>
    <nav class="mobile-nav" aria-label="Navegação principal">${nav()}</nav></div>`;
}

function animateAmounts(items) {
  if (reducedMotion.matches) return;
  const targets = items.map(([id, from, to]) => [document.getElementById(id), from, to]).filter(([node, from, to]) => node && from != null && to != null && from !== to);
  if (!targets.length) return;
  let start;
  for (const [node, from] of targets) node.textContent = money(from);
  const tick = now => {
    start ??= now;
    const progress = Math.min(1, (now - start) / 580);
    for (const [node, from, to] of targets) node.textContent = money(Math.round(from + (to - from) * (1 - (1 - progress) ** 3)));
    if (progress < 1) numberFrame = requestAnimationFrame(tick);
  };
  numberFrame = requestAnimationFrame(tick);
}

function balanceChart(series) {
  if (!series?.length) return '';
  const values = series.map(point => point.amount);
  const min = Math.min(...values), max = Math.max(...values);
  const points = values.map((value, index) => [6 + index * 588 / Math.max(1, values.length - 1), min === max ? 45 : 78 - ((value - min) / (max - min)) * 66]);
  let line = `M${points[0].join(' ')}`;
  for (let index = 1; index < points.length; index++) {
    const [left, top] = points[index - 1], [right, bottom] = points[index];
    const mid = (left + right) / 2;
    line += ` C${mid} ${top} ${mid} ${bottom} ${right} ${bottom}`;
  }
  const first = series[0], last = series.at(-1);
  return `<div class="balance-chart"><svg viewBox="0 0 600 88" preserveAspectRatio="none" role="img" aria-label="Saldo de ${money(first.amount)} no início do período a ${money(last.amount)} no fim"><defs><linearGradient id="balance-aurora-fill" x2="0" y2="1"><stop stop-color="#c5edae" stop-opacity=".25"/><stop offset="1" stop-color="#c5edae" stop-opacity="0"/></linearGradient></defs><path d="${line} L594 88 L6 88 Z" fill="url(#balance-aurora-fill)"/><path class="balance-signal" d="${line}" fill="none" stroke="currentColor" stroke-width="2.5" vector-effect="non-scaling-stroke" pathLength="1"/></svg><div class="balance-dates"><span>${date(first.date).slice(0, 5)}</span><span>${date(last.date).slice(0, 5)}</span></div></div>`;
}

function investments() {
  const { positions, income, entries, configured } = investmentData;
  const valued = positions.filter(item => item.quote);
  const cost = positions.reduce((sum, item) => sum + item.cost, 0);
  const market = valued.reduce((sum, item) => sum + item.quantity * item.quote.cents, 0);
  const complete = valued.length === positions.length;
  const payouts = income.reduce((sum, item) => sum + item.amount, 0);
  const totals = [['Valor de mercado', complete ? market : null], ['Custo da carteira', cost], ['Variação de preço', complete ? market - cost : null], ['Proventos no mês', payouts]];
  const summary = `<div class="wealth-totals portfolio-totals">${totals.map(([label, value]) => `<div class="stat"><span>${label}</span><strong>${money(value)}</strong></div>`).join('')}</div>`;
  const available = positions.filter(item => !investmentFilter || item.type === investmentFilter);
  const filter = `<label class="portfolio-filter">Tipo de ativo<select id="investment-filter">${option('', 'Todos', investmentFilter)}${options(['Ação', 'FII', 'BDR', 'ETF'], investmentFilter)}</select></label>`;
  const rows = available.map(item => {
    const price = item.quote;
    const value = price ? item.quantity * price.cents : null;
    const timestamp = price ? (price.source === 'manual' ? date(new Date(price.time).toISOString().slice(0,10)) : symbolsTime.format(price.time)) : '';
    const detail = price ? `${price.source === 'manual' ? 'Cotação manual' : 'Brapi'} · ${timestamp}` : 'Sem cotação disponível';
    return `<article class="portfolio-item"><div class="panel-heading"><div><h3>${esc(item.symbol)}</h3><small>${esc(item.type)} · ${esc(detail)}</small></div><div class="actions">${action('+ Compra', 'investment-buy', '', item.symbol)}${action('Cotação manual', 'investment-manual', 'link', item.symbol)}</div></div>
      <dl>${[['Quantidade', item.quantity], ['Preço médio', money(item.cost / item.quantity)], ['Cotação', money(price?.cents)], ['Valor da posição', money(value)], ['Variação de preço', money(value === null ? null : value - item.cost)]].map(([label, amount]) => `<div><dt>${label}</dt><dd>${amount}</dd></div>`).join('')}</dl></article>`;
  }).join('');
  const payoutRows = [...income].sort((a,b) => b.date.localeCompare(a.date)).map(item => wealthRow(`${item.symbol} · ${item.payout}`, item.amount, date(item.date))).join('');
  const moves = [...entries].sort((a,b) => b.date.localeCompare(a.date)).map(item => `<div class="wealth-row"><span>${esc(item.symbol)} · ${item.kind === 'buy' ? 'Compra' : item.kind === 'sell' ? 'Venda' : esc(item.payout)}<small>${date(item.date)}${item.quantity ? ` · ${item.quantity} un.` : ''}</small></span><strong>${money(item.amount)}</strong>${action('Excluir', 'investment-delete', 'link', item.id)}</div>`).join('');
  const note = !complete ? 'Há ativos sem cotação. Os totais de mercado e de variação ficam em branco até todos terem um preço.' : 'Carteira atual. O mês selecionado filtra os proventos e as movimentações.';
  return panel('Resumo da carteira', note, summary, action('Atualizar cotações', 'investment-refresh')) +
    `<div class="lower">${panel('Posições atuais', configured ? '' : 'Sem chave da brapi, cotações automáticas são limitadas aos ativos de teste.', filter + (rows || empty('Nenhuma posição para exibir.')))}${panel('Proventos no mês', '', payoutRows || empty('Nenhum provento recebido neste mês.'), positions.length || investmentData.symbols.length ? action('+ Registrar', 'investment-entry', '', 'income') : '')}</div>` +
    panel('Movimentações do mês', '', moves || empty('Nenhuma movimentação de investimento neste mês.'), positions.length ? action('Registrar venda', 'investment-entry', '', 'sell') : '');
}

function cardName(id) { return data.cards.find(card => card.id === id)?.name || 'Cartão'; }
function descriptions(entry) {
  return [date(entry.date), entry.paidDate ? `Paga ${date(entry.paidDate)}` : '', entry.type === 'credit' || entry.cardId ? cardName(entry.cardId) : entry.method, entry.category, entry.actor].filter(Boolean).join(' · ');
}
function entryRow(entry) {
  const plus = ['income', 'refund'].includes(entry.type);
  return `<button class="row" data-action="edit" data-value="${esc(entry.id)}"><span class="row-icon" aria-hidden="true">${symbols[entry.type]}</span>
    <span><strong>${esc(entry.description)}</strong><small>${esc(descriptions(entry))}</small></span>
    <span class="money${plus ? ' positive' : ''}">${plus ? '+ ' : '− '}${money(entry.amount)}${entry.type === 'bill' ? `<small>${entry.paidDate ? 'Paga' : 'Em aberto'}</small>` : ''}</span></button>`;
}
function monthEntries() {
  return data.entries.filter(item => item.date.startsWith(data.month) || item.paidDate?.startsWith(data.month)).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}
function panel(title, subtitle, content, buttons = '') {
  return `<section class="panel"><div class="panel-heading"><div><h2>${title}</h2>${subtitle ? `<p>${subtitle}</p>` : ''}</div>${buttons}</div>${content}</section>`;
}
function overview() {
  const current = data.today.slice(0, 7);
  const caption = data.month < current ? 'Saldo registrado no fim do mês' : 'Saldo registrado da conta';
  const stats = [['↙', 'Entradas do mês', data.income, 'income'], ['↗', 'Saídas pagas', data.outflow, 'outflow'], ['◷', 'Compromissos em aberto', data.commitments, 'commitments'], ['▱', 'Faturas em aberto no mês', data.openInvoicesThisMonth, 'invoices']];
  const future = data.invoiceList.filter(item => item.month > data.month && item.outstanding > 0);
  const upcomingMonth = future[0]?.month;
  const upcoming = future.filter(item => item.month === upcomingMonth);
  const upcomingTotal = upcoming.reduce((sum, item) => sum + item.outstanding, 0);
  const dueDates = [...new Set(upcoming.map(item => date(item.due).slice(0, 5)))];
  const nextRows = upcoming.map(item => {
    const recent = item.items.slice(0, 4).map(entry => `<div class="upcoming-row"><span>${esc(entry.description)}${entry.importInstallment ? ` · ${esc(entry.importInstallment)}` : entry.parts > 1 ? ` · ${entry.part}/${entry.parts}` : ''}</span><strong>${money(entry.amount)}</strong></div>`).join('');
    return `<section class="upcoming-card"><div class="upcoming-row"><h3>${esc(cardName(item.cardId))}</h3><strong>${money(item.outstanding)}</strong></div>${recent}${item.items.length > 4 ? `<small>Mais ${item.items.length - 4} lançamento(s) na fatura.</small>` : ''}</section>`;
  }).join('');
  const upcomingCard = upcomingMonth ? `<section class="stat next-invoice-wrap"><button class="stat next-invoice" type="button" data-action="expand-invoice" aria-expanded="${expandedInvoice}" aria-controls="upcoming-invoice"><div><span>${upcoming.length === 1 ? 'Próxima fatura' : 'Próximas faturas'} · ${titleCase(monthLabel(upcomingMonth))}</span><small>${dueDates.length === 1 ? 'Vence em' : 'Vencimentos'} ${dueDates.join(', ')}</small></div><strong>${money(upcomingTotal)} <span class="invoice-chevron" aria-hidden="true">⌄</span></strong></button><div id="upcoming-invoice" class="invoice-disclosure" data-open="${expandedInvoice}" ${expandedInvoice ? '' : 'inert'}><div class="invoice-disclosure-inner"><div class="invoice-preview">${nextRows}${action('Ver fatura completa', 'view-invoice', 'link', upcomingMonth)}</div></div></div></section>` : '';
  const recent = monthEntries().slice(0, 6);
  const max = Math.max(1, ...data.spending.map(([, sum]) => Math.abs(sum)));
  const graph = data.spending.length ? `<div class="bars">${data.spending.slice(0, 7).map(([category, sum]) => `<div><div class="bar-label"><span>${esc(category)}</span><b class="${sum < 0 ? 'negative' : ''}">${money(sum)}</b></div><progress class="bar" max="${max}" value="${Math.abs(sum)}" aria-label="${esc(category)}"></progress></div>`).join('')}</div>` : empty('As categorias aparecem após o primeiro gasto do mês.');
  return `<div class="overview"><section class="balance aurora-balance${animateMonth ? ' aurora-animate' : ''}"><div><p class="caption">${caption} · ${esc(data.opening.name)}</p><p class="amount" id="overview-balance" aria-label="${money(data.balance)}">${money(data.balance)}</p>
    <p class="balance-footer">Após compromissos ${data.projected == null ? '—' : `<strong id="overview-forecast" aria-label="${money(data.projected)}">${money(data.projected)}</strong>`}</p></div>${balanceChart(data.balanceSeries)}</section>
    <div class="stats">${stats.map(([symbol, label, amount, name]) => `<button class="stat" data-action="detail" data-value="${name}"><b aria-hidden="true">${symbol}</b><span>${label}</span><strong>${money(amount)}</strong></button>`).join('')}${upcomingCard}</div></div>
    <div class="lower">${panel('Movimentações recentes', '', recent.length ? `<div class="list">${recent.map(entryRow).join('')}</div>` : empty('Nenhuma movimentação neste mês.'), action('Ver histórico', 'nav', 'link', 'history'))}
    <div>${panel('Gastos por categoria', 'Inclui as parcelas da fatura do mês.', graph)}${data.inflows.length ? panel('Entradas por origem', '', `<div class="bars">${data.inflows.map(([label, sum]) => `<div class="bar-label"><span>${esc(label)}</span><b>${money(sum)}</b></div>`).join('')}</div>`) : ''}</div></div>`;
}

function historyEntries() {
  return monthEntries().filter(item => (!filters.search || `${item.description} ${item.actor}`.toLocaleLowerCase('pt-BR').includes(filters.search.trim().toLocaleLowerCase('pt-BR'))) &&
    (!filters.category || item.category === filters.category) && (!filters.method || (item.type === 'credit' || (item.type === 'refund' && item.cardId) ? 'Crédito' : item.method) === filters.method) && (!filters.actor || item.actor === filters.actor) && (!filters.card || item.cardId === filters.card));
}
function historyList() {
  const entries = historyEntries();
  return entries.length ? `<div class="list">${entries.map(entryRow).join('')}</div>` : empty('Nenhum lançamento para estes filtros.');
}
function history() {
  const navigation = `<nav class="actions history-tabs" aria-label="Seções do histórico">${action('Lançamentos', 'history-mode', historyView === 'entries' ? 'primary' : '', 'entries')}${action('Patrimônio', 'history-mode', historyView === 'wealth' ? 'primary' : '', 'wealth')}</nav>`;
  if (historyView === 'wealth') return navigation + wealthView();
  const actors = [...new Set(data.entries.map(item => item.actor))].sort();
  return navigation + panel('Lançamentos do mês', '', `<div class="filters"><label>Buscar<input id="filter-search" type="search" placeholder="Ex. supermercado" value="${esc(filters.search)}"></label>
    <label>Categoria<select id="filter-category">${option('', 'Todas', filters.category)}${options([...data.categories, 'Fatura'], filters.category)}</select></label>
    <label>Forma<select id="filter-method">${option('', 'Todas', filters.method)}${options([...data.methods, 'Crédito'], filters.method)}</select></label>
    <label>Registrado por<select id="filter-actor">${option('', 'Todos', filters.actor)}${options(actors, filters.actor)}</select></label>
    <label>Cartão<select id="filter-card">${option('', 'Todos', filters.card)}${data.cards.map(card => option(card.id, card.name, filters.card)).join('')}</select></label></div>
    <div id="history-list">${historyList()}</div>`, action('Exportar CSV', 'export'));
}

function wealthRow(label, amount, detail = '') {
  return `<div class="wealth-row"><span>${esc(label)}${detail ? `<small>${esc(detail)}</small>` : ''}</span><strong>${money(amount)}</strong></div>`;
}
function wealthView() {
  if (!wealth) return panel('Patrimônio', '', empty('Escolha o mês atual ou um mês anterior para consultar o patrimônio.'));
  const current = wealth.points.at(-1);
  const previous = wealth.points.at(-2);
  const items = wealth.snapshot?.items || [];
  const tabs = [['allocation', 'Onde está'], ['trend', 'Evolução'], ['flow', 'Para onde foi'], ['check', 'Conferência']];
  const totals = `<div class="wealth-totals">${[['Patrimônio líquido', current.net], ['Bens e saldos', current.net === null ? null : current.assets], ['Dívidas registradas', current.debts]].map(([label,value]) => `<div class="stat"><span>${label}</span><strong>${money(value)}</strong></div>`).join('')}</div>`;
  const controls = `<nav class="actions history-tabs" aria-label="Visões de patrimônio">${tabs.map(([key,label]) => action(label, 'asset-view', assetView === key ? 'primary' : '', key)).join('')}</nav>`;
  const intro = panel('Patrimônio do mês', wealth.snapshot ? 'Saldos deste mês e compromissos registrados nos cartões.' : 'Registre os itens deste mês para calcular o patrimônio líquido.', totals, action(wealth.snapshot ? 'Editar valores' : 'Registrar valores', 'edit-wealth'));
  if (assetView === 'allocation') {
    const balances = wealthRow(data.opening.name, current.balance, 'Disponível para o dia a dia') + items.filter(item => item.type !== 'debt').map(item => wealthRow(item.name, item.amount, assetTypes[item.type])).join('');
    const debts = wealthRow('Cartões e parcelas em aberto', current.cardDebt) + (current.balance < 0 ? wealthRow('Saldo negativo da conta', -current.balance) : '') + items.filter(item => item.type === 'debt').map(item => wealthRow(item.name, item.amount)).join('');
    return intro + controls + `<div class="lower">${panel('Onde está o dinheiro', '', balances)}${panel('Dívidas', '', debts)}</div>`;
  }
  if (assetView === 'trend') {
    const compare = current.net != null && previous?.net != null;
    const earnings = wealth.snapshot?.investmentReturn;
    const investmentChange = current.values.investment - (previous?.values.investment ?? 0);
    const investmentRows = earnings == null ? wealthRow('Variação em investimentos', investmentChange) : wealthRow('Rendimento informado', earnings) + wealthRow('Demais variações nos investimentos', investmentChange - earnings);
    const changes = compare ? wealthRow('Variação da conta principal', current.balance - previous.balance) + wealthRow('Variação em reservas', current.values.reserve - previous.values.reserve) + investmentRows + wealthRow('Variação dos bens', current.values.property - previous.values.property) + wealthRow('Efeito da variação das outras dívidas', previous.values.debt - current.values.debt) + wealthRow('Efeito da variação da dívida no cartão', previous.cardDebt - current.cardDebt) + wealthRow('Variação do patrimônio líquido', current.net - previous.net) : empty('Registre os valores deste mês e do anterior para comparar.');
    const chart = wealth.points.some(item => item.net !== null) ? `<canvas class="wealth-chart" id="patrimonio-chart" role="img" aria-label="Valores de patrimônio detalhados abaixo"></canvas>` : '';
    return intro + controls + panel('Evolução do patrimônio líquido', 'Meses sem registro ficam sem valor.', chart + wealth.points.map(item => `<button class="row wealth-month" data-action="goto-month" data-value="${item.month}"><span>${titleCase(monthLabel(item.month))}</span><b>${money(item.net)}</b></button>`).join('')) + panel('O que mudou no mês', 'Variação dos saldos e das dívidas registradas.', changes);
  }
  if (assetView === 'flow') {
    return intro + controls + `<div class="lower">${panel('Fluxo de caixa', '', wealthRow('Entradas recebidas', data.income) + wealthRow('Saídas pagas', data.outflow) + wealthRow('Resultado do mês', data.income - data.outflow))}${panel('Gastos por categoria', 'Contas por vencimento e parcelas por fatura.', data.spending.map(([name,value]) => wealthRow(name,value)).join('') || empty('Nenhum gasto registrado neste mês.'))}</div>`;
  }
  const compared = (label, registered, statement) => wealthRow(label, registered, statement == null ? 'Extrato ainda não informado' : registered == null ? `No extrato ${money(statement)} · Saldo do app indisponível` : `No extrato ${money(statement)} · ${statement === registered ? 'Saldo confere' : `Diferença de ${money(statement - registered)}`}`);
  const snapshot = wealth.snapshot;
  return intro + controls + panel('Conferir saldos com o extrato', snapshot?.checkedDate ? `Extrato de ${date(snapshot.checkedDate)}` : 'Informe o saldo e a data do extrato em Editar valores.', compared(data.opening.name, snapshot?.checkedDate ? wealth.checkedBalance : current.balance, snapshot?.statement) + items.filter(item => ['reserve','investment'].includes(item.type)).map(item => compared(item.name,item.amount,item.statement)).join(''));
}

function drawWealthChart() {
  wealthChart?.disconnect();
  const canvas = document.querySelector('#patrimonio-chart');
  if (!canvas) return;
  const points = wealth.points;
  const draw = () => {
    const width = canvas.clientWidth, height = 170, scale = window.devicePixelRatio || 1;
    if (!width) return;
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d'), style = getComputedStyle(canvas);
    ctx.scale(scale, scale);
    const values = points.map(point => point.net).filter(value => value !== null);
    const min = Math.min(...values), max = Math.max(...values);
    let last = null;
    points.forEach((point,index) => {
      const x = 24 + index * (width-48) / Math.max(1,points.length-1);
      ctx.font = '12px system-ui'; ctx.textAlign = 'center'; ctx.fillStyle = style.getPropertyValue('--muted').trim();
      ctx.fillText(monthLabel(point.month).slice(0,3),x,160);
      if (point.net === null) { last = null; return; }
      const y = min === max ? 78 : 134 - (point.net-min) / (max-min) * 116;
      ctx.strokeStyle = ctx.fillStyle = style.getPropertyValue('--green').trim(); ctx.lineWidth = 2;
      if (last) { ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(x,y); ctx.stroke(); }
      ctx.beginPath(); ctx.arc(x,y,4,0,Math.PI*2); ctx.fill();
      last = [x,y];
    });
  };
  draw();
  wealthChart = new ResizeObserver(draw);
  wealthChart.observe(canvas);
}
function exportHistory() {
  const cell = value => {
    const raw = String(value ?? '');
    const protectedValue = /^[\s]*[=+\-@\t\r\n]/.test(raw) ? `'${raw}` : raw;
    return `"${protectedValue.replaceAll('"', '""')}"`;
  };
  const rows = [['Data', 'Tipo', 'Descrição', 'Categoria', 'Valor (R$)', 'Forma', 'Cartão', 'Mês da fatura', 'Data de pagamento da conta', 'Registrado por'],
    ...historyEntries().map(item => [date(item.date), types[item.type], item.description, item.category, amountInput(item.amount), item.method, item.cardId ? cardName(item.cardId) : '', item.invoice, date(item.paidDate), item.actor])];
  const url = URL.createObjectURL(new Blob(['\ufeff', rows.map(row => row.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: `em-comum-${data.month}.csv` });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function cards() {
  const tiles = data.cards.map(card => {
    const used = data.invoiceList.filter(item => item.cardId === card.id).reduce((sum, item) => sum + item.outstanding, 0);
    const available = card.limit == null ? null : card.limit - used;
    return `<div class="card-tile"><strong>▱ &nbsp; ${esc(card.name)}</strong><small>${esc(card.holder || 'Titular não informado')}</small><small>Fecha dia ${card.closeDay} · Vence dia ${card.dueDay}</small>
      <dl class="card-limit"><div><dt>Limite total</dt><dd>${money(card.limit)}</dd></div><div><dt>Comprometido</dt><dd>${money(used)}</dd></div><div><dt>Disponível estimado</dt><dd class="${available < 0 ? 'negative' : ''}">${money(available)}</dd></div></dl>
      ${action(card.limit == null ? 'Definir limite' : 'Editar limite', 'card-limit', '', card.id)}</div>`;
  }).join('');
  const current = data.invoiceList.filter(item => item.month === data.month);
  const future = data.invoiceList.filter(item => item.month > data.month && item.outstanding > 0);
  return panel('Meus cartões', '', tiles ? `<div class="card-grid">${tiles}</div>` : empty('Cadastre um cartão para registrar a primeira compra no crédito.'), `<div class="actions">${data.cards.length ? action('Importar PDF Cresol', 'import-cresol') : ''}${action('Cadastrar cartão', 'card')}</div>`) +
    (current.length ? current.map(invoicePanel).join('') : panel('Faturas do mês', '', empty('Sem faturas neste mês.'))) +
    (future.length ? panel('Compromissos futuros', '', future.map(item => `<button class="row" data-action="goto-month" data-value="${item.month}"><span class="row-icon" aria-hidden="true">▱</span><span><strong>${esc(cardName(item.cardId))}</strong><small>${titleCase(monthLabel(item.month))} · Vence em ${date(item.due)}</small></span><span class="money">${money(item.outstanding)}</span></button>`).join('')) : '');
}
function invoicePanel(invoice) {
  return panel(`Fatura · ${esc(cardName(invoice.cardId))}`, `Vencimento em ${date(invoice.due)}`,
    `<div class="invoice-summary"><div>Total<strong>${money(invoice.total)}</strong></div><div>Pago<strong>${money(invoice.paid)}</strong></div><div>Em aberto<strong>${money(invoice.outstanding)}</strong></div>${invoice.carriedCredit ? `<div>Crédito anterior<strong>${money(invoice.carriedCredit)}</strong></div>` : ''}${invoice.nextCredit ? `<div>Crédito para a próxima fatura<strong>${money(invoice.nextCredit)}</strong></div>` : ''}</div>
    <div class="list">${invoice.items.map(item => `<button class="row" data-action="edit" data-value="${esc(item.entryId)}"><span class="row-icon" aria-hidden="true">${item.amount < 0 ? '↶' : '▱'}</span><span><strong>${esc(item.description)}</strong><small>${esc(item.category)}${item.importInstallment ? ` · Parcela ${esc(item.importInstallment)}` : item.parts > 1 ? ` · Parcela ${item.part} de ${item.parts}` : ''}</small></span><span class="money">${money(item.amount)}</span></button>`).join('')}${invoice.payments.map(entryRow).join('')}</div>`,
    invoice.outstanding ? action('Registrar pagamento', 'pay-invoice', '', invoice.key) : '<span class="badge">Sem saldo a pagar</span>');
}
function billsForReport(report) {
  return report.entries.filter(item => item.type === 'bill' && (item.date.startsWith(report.month) || item.paidDate?.startsWith(report.month) || (item.date.slice(0, 7) < report.month && !item.paidDate))).sort((a, b) => a.date.localeCompare(b.date));
}
const pendingBillsAmount = report => billsForReport(report).filter(item => !item.paidDate).reduce((sum, item) => sum + item.amount, 0);
function bills() {
  const all = billsForReport(data);
  const entries = all.filter(item => billView === 'all' || Boolean(item.paidDate) === (billView === 'paid'));
  const receipt = billReceipt ? `<p class="bill-receipt" role="status"><span aria-hidden="true">✓</span>${esc(billReceipt)} marcada como paga.</p>` : '';
  const totals = `<div class="bill-totals"><div class="stat"><span>Saldo registrado</span><strong id="bill-balance" aria-label="${money(data.balance)}">${money(data.balance)}</strong></div><div class="stat"><span>Contas pendentes</span><strong id="bill-pending" aria-label="${money(pendingBillsAmount(data))}">${money(pendingBillsAmount(data))}</strong></div></div>`;
  const actions = `<div class="actions bill-filters" aria-label="Filtrar contas">${[['all','Todas'],['open','Pendentes'],['paid','Pagas']].map(([key,label]) => `<button type="button" class="button ${billView === key ? 'primary' : ''}" data-action="bill-view" data-value="${key}" aria-pressed="${billView === key}">${label}</button>`).join('')}</div>`;
  return receipt + totals + actions + panel('Contas e vencimentos', 'As contas recorrentes podem ser copiadas do mês anterior.', entries.length ? entries.map(item => `<div class="row"><span class="row-icon" aria-hidden="true">${item.paidDate ? '✓' : '▤'}</span><span><strong>${esc(item.description)}</strong><small>${date(item.date)} · ${esc(item.category)}${item.recurring ? ' · Recorrente' : ''}</small></span><span class="money">${money(item.amount)}<small>${item.paidDate ? `Paga ${date(item.paidDate)}` : item.date < data.today ? 'Vencida' : 'A vencer'}</small></span><div class="actions wide-row">${action('Editar', 'edit', 'link', item.id)}${item.paidDate ? '' : action('Marcar como paga', 'pay-bill', '', item.id)}</div></div>`).join('') : empty('Nenhuma conta neste filtro.'), action('Copiar recorrentes', 'copy-bills'));
}

function auditList() {
  return auditRows.length ? `<div class="list">${auditRows.map(item => {
    const detail = item.detail.after || item.detail.before || item.detail;
    const before = item.detail.before;
    const after = item.detail.after;
    const amountChange = before && after && before.amount !== after.amount ? ` · ${money(before.amount)} → ${money(after.amount)}` : '';
    return `<div class="row"><span class="row-icon" aria-hidden="true">≡</span><span><strong>${esc(item.action)}</strong><small>${esc(detail.description || detail.name || '')}${amountChange}</small><small>${esc(item.actor)} · ${esc(new Date(item.at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }))}</small></span></div>`;
  }).join('')}</div>${auditRows.length % 50 === 0 ? action('Ver alterações anteriores', 'more-audit') : ''}` : empty('As alterações do orçamento aparecem aqui.');
}
function settings() {
  const admin = session.user.role === 'admin';
  return panel('Aparência', '', themePicker()) +
    panel('Conta principal', 'O saldo de abertura corresponde ao início do dia informado.', `<div class="notice-box"><strong>${esc(data.opening.name)}</strong> · ${money(data.opening.amount)} em ${date(data.opening.date)}</div>${admin && !session.demo && !data.opening.configured ? '<p class="muted">Informe o saldo inicial para acompanhar o valor disponível na conta.</p>' : ''}`, admin ? action('Editar saldo inicial', 'opening') : '') +
    (admin && !session.demo ? panel('Acesso ao orçamento', 'A pessoa convidada usa seu próprio e-mail e autenticador.', members.length ? members.map(member => `<div class="row"><span class="row-icon" aria-hidden="true">◎</span><span><strong>${esc(member.name)}</strong><small>${esc(member.email)} · ${esc(member.status)}</small></span>${action('Revogar', 'revoke', 'danger', member.id)}</div>`).join('') : empty('Nenhum participante convidado.'), !members.length || members[0].status === 'Pendente' ? action('Gerar convite', 'invite') : '') : '') +
    panel('Histórico de alterações', '', `<div id="audit-list">${auditList()}</div>`) + (session.demo ? '' : action('Sair da conta', 'logout'));
}

function showDialog(title, content) {
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">${title}</h2><button type="button" data-action="close" aria-label="Fechar">×</button></div>${content}`;
  if (!dialog.open) dialog.showModal();
}
function field(label, control, wide = false) { return `<label${wide ? ' class="wide"' : ''}>${label}${control}</label>`; }
function input(name, value, extra = '') { return `<input name="${name}" value="${esc(value)}" ${extra}>`; }
function select(name, content) { return `<select name="${name}" required>${content}</select>`; }
function choices(name, all, selected) { return select(name, option('', 'Selecione', selected) + options(all, selected)); }
function moneyInput(value) { return input('amount', value, 'required inputmode="decimal" placeholder="0,00"'); }
function formMarkup(content, label, left = '') {
  return `<form><div class="fields">${content}</div><div class="form-error" role="alert" hidden></div><div class="form-actions">${left}${action('Cancelar', 'close')}<button type="submit" class="button primary">${label}</button></div></form>`;
}
function formHandler(form, submit) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (form.dataset.saving) return;
    const error = form.querySelector('.form-error');
    const button = form.querySelector('[type=submit]');
    error.hidden = true;
    form.dataset.saving = 'true';
    button.disabled = true;
    try { await submit(fields(form)); }
    catch (problem) { error.textContent = problem.message; error.hidden = false; }
    finally { delete form.dataset.saving; button.disabled = false; }
  });
}
async function afterSave(message) {
  dialog.close();
  notify(message);
  await load();
}

function entryDialog(existing = null, preset = {}) {
  const initial = { type: 'expense', date: data.today, method: 'Pix', parts: 1, ...existing, ...preset };
  const requestId = globalThis.crypto?.randomUUID?.();
  const fixed = Boolean(existing || preset.type === 'payment' || preset.mode === 'pay-bill');
  const title = preset.mode === 'pay-bill' ? 'Pagar conta' : existing ? 'Editar lançamento' : preset.type === 'payment' ? 'Pagar fatura' : 'Novo lançamento';
  showDialog(title, '<div id="entry-form"></div>');
  const container = dialog.querySelector('#entry-form');
  function draw(values) {
    const { type } = values;
    const bill = type === 'bill';
    const credit = type === 'credit';
    const payment = type === 'payment';
    const refund = type === 'refund';
    const cash = type === 'income' || type === 'expense' || payment;
    const originals = data.entries.filter(item => item.type === 'expense' || item.type === 'credit').sort((a, b) => b.date.localeCompare(a.date));
    const incomeCategories = ['Salário', 'Aporte ao orçamento', 'Outras entradas'];
    const categories = type === 'income' ? incomeCategories : data.categories.filter(item => !incomeCategories.includes(item));
    const choicesForType = Object.entries(types).filter(([key]) => key !== 'payment');
    const showRefundInvoice = originals.some(item => item.id === values.originalId && item.cardId);
    const parts = [
      fixed ? '' : field('Tipo de lançamento', select('type', choicesForType.map(([key, label]) => option(key, label, type)).join('')), true),
      field('Descrição', input('description', values.description, 'required maxlength="120" placeholder="Ex. supermercado"'), true),
      field('Valor em reais', moneyInput(values.amountText ?? amountInput(values.amount))),
      field(bill ? 'Vencimento' : 'Data', input('date', values.date, `type="date" required ${bill ? '' : `max="${data.today}"`}`)),
      payment || refund ? '' : field('Categoria', choices('category', categories, values.category)),
      cash ? field('Forma de pagamento', choices('method', data.methods, values.method)) : '',
      credit ? field('Cartão', select('cardId', option('', 'Selecione', values.cardId) + data.cards.map(card => option(card.id, card.name, values.cardId)).join(''))) : '',
      credit ? field('Parcelas', input('parts', values.parts || 1, 'type="number" min="1" max="36" required')) : '',
      credit ? field('Primeira fatura (opcional)', input('invoice', values.invoice, 'type="month"'), true) : '',
      refund ? field('Compra original', select('originalId', option('', 'Selecione', values.originalId) + originals.map(entry => option(entry.id, `${date(entry.date)} · ${entry.description} · ${money(entry.amount)}`, values.originalId)).join('')), true) : '',
      showRefundInvoice && refund ? field('Fatura do estorno (opcional)', input('invoice', values.invoice, 'type="month"'), true) : '',
      bill ? field('Data de pagamento', input('paidDate', values.paidDate, `type="date" max="${data.today}"${preset.mode === 'pay-bill' ? ' required' : ''}`)) : '',
      bill ? field('Forma se paga', `<select name="method">${option('', 'Selecione', values.method)}${options(data.methods, values.method)}</select>`) : '',
      bill ? `<label class="wide inline-check"><input type="checkbox" name="recurring" ${values.recurring ? 'checked' : ''}>Conta recorrente</label>` : '',
      payment ? `<p class="wide muted">${esc(cardName(values.cardId))} · ${monthLabel(values.invoice)}</p>` : '',
      credit && !data.cards.length ? '<p class="wide muted">Cadastre um cartão na área Cartões para continuar.</p>' : '',
      existing ? `<p class="wide dialog-meta">Registrado por ${esc(existing.actor)}${existing.updatedBy && existing.updatedBy !== existing.actor ? ` · Atualizado por ${esc(existing.updatedBy)}` : ''}</p>` : ''
    ].join('');
    container.innerHTML = formMarkup(parts, 'Salvar', existing && !preset.mode ? action('Excluir', 'delete', 'danger', existing.id) : '');
    const form = container.querySelector('form');
    const snapshot = () => ({ ...values, ...fields(form), amountText: form.elements.amount.value, recurring: form.elements.recurring?.checked });
    if (!fixed) form.elements.type.addEventListener('change', () => {
      const next = snapshot();
      draw({ ...next, invoice: '', cardId: '', paidDate: '', date: next.type === 'bill' || next.date <= data.today ? next.date : data.today });
      container.querySelector('[name=type]').focus();
    });
    form.elements.originalId?.addEventListener('change', () => {
      draw({ ...snapshot(), invoice: '' });
      container.querySelector('[name=originalId]').focus();
    });
    formHandler(form, async payload => {
      await request('entries', existing ? 'PUT' : 'POST', { ...payload, id: existing?.id, version: existing ? existing.version || 0 : undefined, requestId, type, amount: cents(payload.amount), parts: Number(payload.parts), recurring: Boolean(payload.recurring), cardId: payment ? values.cardId : payload.cardId, invoice: payment ? values.invoice : payload.invoice });
      if (view === 'bills' && type === 'bill' && payload.paidDate && !existing?.paidDate) {
        billReceipt = payload.description;
        billView = 'paid';
        dialog.close();
        await load();
        return;
      }
      await afterSave(existing ? 'Lançamento atualizado.' : 'Lançamento registrado.');
    });
  }
  draw(initial);
}

function simpleDialog(title, content, label, submit) {
  showDialog(title, formMarkup(content, label));
  formHandler(dialog.querySelector('form'), submit);
}
function investmentDialog(kind, symbol = '') {
  const existing = investmentData.positions.find(item => item.symbol === symbol);
  const requestId = globalThis.crypto.randomUUID();
  const trade = kind === 'buy' || kind === 'sell';
  const title = { buy:'Registrar compra', sell:'Registrar venda', income:'Registrar provento', manual:'Informar cotação manual' }[kind];
  const code = kind === 'buy' ? field('Código do ativo', input('symbol', symbol, 'required maxlength="6" pattern="[A-Za-z0-9]{4}[0-9]{1,2}" autocapitalize="characters" placeholder="Ex. BBSE3"'))
    : kind === 'manual' ? `<p class="wide">${esc(symbol)}</p>` : field('Ativo', choices('symbol', kind === 'sell' ? investmentData.positions.map(item => item.symbol) : investmentData.symbols, symbol));
  const type = kind === 'buy' ? field('Tipo', choices('type', ['Ação','FII','BDR','ETF'], existing?.type)) : kind === 'income' ? field('Tipo de provento', choices('payout', ['Dividendo','Rendimento','JCP'])) : '';
  const quantity = trade ? field('Quantidade', input('quantity', '', 'type="number" required min="1" max="1000000"')) : '';
  const labels = { buy:'Total pago, incluindo taxas', sell:'Total líquido recebido', income:'Valor líquido recebido', manual:'Preço por unidade' };
  simpleDialog(title, code + type + field('Data', input('date', data.today, `type="date" required max="${data.today}"`)) + quantity + field(labels[kind], moneyInput('')), 'Salvar', async payload => {
    const entry = { ...payload, symbol: kind === 'manual' ? symbol : payload.symbol, quantity: trade ? Number(payload.quantity) : undefined, amount: cents(payload.amount), kind, id: requestId };
    await request(kind === 'manual' ? 'investimentos/cotacao-manual' : 'investimentos', kind === 'manual' ? 'PUT' : 'POST', entry);
    if (kind !== 'manual') selectedMonth = payload.date.slice(0, 7);
    await afterSave(kind === 'manual' ? 'Cotação manual registrada.' : 'Movimentação registrada.');
  });
}

let quoteRefresh;
function updateInvestmentQuotes(revision = loadVersion, manual = false) {
  const month = data.month;
  quoteRefresh ??= request('investimentos/cotacoes', 'POST', { month }).finally(() => { quoteRefresh = null; });
  return quoteRefresh.then(async () => {
    if (revision !== loadVersion || view !== 'investments') return;
    const updated = await request(`investimentos?month=${month}`);
    if (revision !== loadVersion || view !== 'investments') return;
    investmentData = updated;
    render();
    if (manual) notify('Cotações conferidas. A data da última cotação aparece em cada ativo.');
  });
}
function editWealth() {
  const snapshot = wealth.snapshot;
  const editingMonth = data.month;
  const rows = snapshot?.items ?? wealth.previousItems;
  showDialog('Registrar patrimônio', formMarkup(`<p class="wide muted">${titleCase(monthLabel(editingMonth))}. Use os saldos do fim do mês, ou de hoje no mês atual.${!snapshot && rows.length ? ' Os valores do mês anterior foram preenchidos como referência. Confira antes de salvar.' : ''}</p>
    <div class="wide" data-wealth-items></div><div class="wide"><button class="button" type="button" data-add-asset>+ Adicionar item</button></div>
    ${field('Saldo da conta principal no extrato (opcional)', input('statement', amountInput(snapshot?.statement), 'inputmode="decimal"'))}
    ${field('Data da conferência pelo extrato', input('checkedDate', snapshot?.checkedDate, `type="date" min="${editingMonth}-01" max="${data.today}"`))}
    ${field('Rendimento dos investimentos no mês (opcional)', input('investmentReturn', amountInput(snapshot?.investmentReturn), 'inputmode="decimal"'), true)}`, 'Salvar'));
  const form = dialog.querySelector('form'), list = form.querySelector('[data-wealth-items]');
  let counter = 0;
  function addItem(item = {}) {
    if (list.children.length >= 30) { notify('O limite é de 30 itens por mês.'); return; }
    const row = document.createElement('fieldset');
    const id = counter++;
    row.className = 'wealth-edit fields';
    row.dataset.index = id;
    row.innerHTML = field('Nome', input(`name-${id}`, item.name, 'required maxlength="60" placeholder="Ex. Reserva de emergência"')) +
      field('Tipo', select(`type-${id}`, Object.entries(assetTypes).map(([key,label]) => option(key,label,item.type)).join(''))) +
      field('Valor registrado em reais', input(`amount-${id}`, amountInput(item.amount), 'required inputmode="decimal"')) +
      field('Valor no extrato (opcional)', input(`statement-${id}`, amountInput(snapshot ? item.statement : null), 'inputmode="decimal"')) +
      '<button type="button" class="button danger" data-remove-asset>Remover item</button>';
    const type = row.querySelector(`[name="type-${id}"]`);
    const statement = row.querySelector(`[name="statement-${id}"]`);
    const toggle = () => { statement.disabled = ['property','debt'].includes(type.value); statement.closest('label').hidden = statement.disabled; };
    type.addEventListener('change', toggle);
    toggle();
    row.querySelector('[data-remove-asset]').addEventListener('click', () => row.remove());
    list.append(row);
    return row;
  }
  rows.forEach(addItem);
  form.querySelector('[data-add-asset]').addEventListener('click', () => addItem()?.querySelector('input').focus());
  formHandler(form, async payload => {
    const parse = value => value?.trim() ? cents(value, true) : null;
    const items = [...list.children].map(row => {
      const id = row.dataset.index;
      return { name: payload[`name-${id}`], type: payload[`type-${id}`], amount: parse(payload[`amount-${id}`]), statement: parse(payload[`statement-${id}`]) };
    });
    await request('patrimonio', 'PUT', { month: editingMonth, version: snapshot?.version ?? 0, items, statement: parse(payload.statement), checkedDate: payload.checkedDate, investmentReturn: parse(payload.investmentReturn) });
    await afterSave('Patrimônio atualizado.');
  });
}
function showDetail(kind) {
  if (kind === 'invoices') {
    view = 'cards';
    return load();
  }
  const income = kind === 'income';
  const commitments = kind === 'commitments';
  const entries = commitments ? data.openBills : monthEntries().filter(entry => income
    ? entry.date.startsWith(data.month) && (entry.type === 'income' || (entry.type === 'refund' && !entry.cardId))
    : (entry.date.startsWith(data.month) && ['expense', 'payment'].includes(entry.type)) || (entry.type === 'bill' && entry.paidDate?.startsWith(data.month)));
  const invoices = commitments ? data.openInvoices.map(item => `<button class="row" data-action="view-invoice" data-value="${item.month}"><span class="row-icon" aria-hidden="true">▱</span><span><strong>${esc(cardName(item.cardId))}</strong><small>Vencimento em ${date(item.due)}</small></span><span class="money">${money(item.outstanding)}</span></button>`).join('') : '';
  showDialog(commitments ? 'Compromissos em aberto' : income ? 'Entradas do mês' : 'Saídas pagas', entries.length || invoices ? `<div class="list">${entries.map(entryRow).join('')}${invoices}</div>` : empty('Nenhum lançamento para este período.'));
}
function openingDialog() {
  const item = data.opening;
  simpleDialog('Saldo de abertura', field('Apelido da conta', input('name', item.name, 'required maxlength="60"'), true) +
    field('Saldo em reais', moneyInput(amountInput(item.amount))) + field('Data do saldo', input('date', item.date, `type="date" required max="${data.today}"`)), 'Salvar', async payload => {
      await request('opening', 'PUT', { ...payload, amount: cents(payload.amount, true) });
      await afterSave('Saldo de abertura atualizado.');
    });
}
function limitField(value) {
  return field('Limite total em reais (opcional)', input('limit', amountInput(value), 'inputmode="decimal" placeholder="Ex. 5000,00"'), true);
}
function cardLimitDialog(card) {
  simpleDialog('Editar limite do cartão', limitField(card.limit), 'Salvar', async payload => {
    await request('cards', 'PUT', { id: card.id, limit: payload.limit.trim() ? cents(payload.limit, true) : null });
    await afterSave('Limite atualizado.');
  });
}
function fileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(new Error('Não foi possível abrir o arquivo.'));
    reader.readAsDataURL(file);
  });
}
function cresolImport() {
  simpleDialog('Importar fatura Cresol', field('Cartão', select('cardId', data.cards.map(card => option(card.id, card.name)).join('')), true) +
    field('PDF original da fatura', '<input type="file" name="pdf" accept=".pdf,application/pdf" required>', true), 'Ler fatura', async payload => {
      if (!payload.pdf.size || payload.pdf.size > 5_000_000) throw new Error('Selecione um PDF de até 5 MB.');
      const preview = await request('cresol/preview', 'POST', { cardId: payload.cardId, pdf: await fileBase64(payload.pdf) });
      showCresolPreview(preview);
    });
}
function showCresolPreview(preview) {
  const categories = data.categories.filter(category => !['Salário', 'Aporte ao orçamento', 'Outras entradas'].includes(category));
  const rows = preview.rows.map((row, index) => {
    const blocked = row.duplicate || row.amount <= 0;
    return `<div class="import-row"><label class="inline-check"><input type="checkbox" name="row-${index}" ${blocked ? 'disabled' : row.possible || !preview.matched ? '' : 'checked'}><span>${esc(row.description)} · ${money(row.amount)}</span></label>
      <small>${date(row.date)}${row.installment ? ` · Parcela ${esc(row.installment)}` : ''}${row.duplicate ? ' · Já importado' : row.amount <= 0 ? ' · Crédito, fora da importação' : row.possible ? ' · Possível duplicata' : ''}</small>
      ${blocked ? '' : field('Categoria', select(`category-${index}`, options(categories, 'Outros')))}</div>`;
  }).join('');
  const note = preview.matched ? 'A soma dos lançamentos lidos confere com o subtotal da fatura.' : 'A soma lida não foi confirmada pelo subtotal. Confira os lançamentos no PDF antes de gravar.';
  simpleDialog('Conferir importação', `<p class="wide muted">${titleCase(monthLabel(preview.invoice))}. ${note} Entram só as compras e parcelas desta fatura. Confira o saldo da fatura e lance eventuais tarifas, créditos e pagamentos separadamente.</p><div class="wide">${rows}</div>`, 'Importar selecionadas', async payload => {
    const selected = preview.rows.flatMap((_, index) => payload[`row-${index}`] ? [{ index, category: payload[`category-${index}`] }] : []);
    const result = await request('cresol/commit', 'POST', { key: preview.key, rows: selected });
    selectedMonth = preview.invoice;
    await afterSave(`${result.count} lançamento(s) importado(s).`);
  });
}
function cardDialog() {
  const day = 'required type="number" min="1" max="31"';
  simpleDialog('Cadastrar cartão', field('Apelido', input('name', '', 'required maxlength="60"')) + field('Titular', input('holder', '', 'maxlength="60"')) +
    field('Dia do fechamento', input('closeDay', '', day)) + field('Dia do vencimento', input('dueDay', '', day)) + limitField(), 'Cadastrar', async payload => {
      await request('cards', 'POST', { ...payload, limit: payload.limit.trim() ? cents(payload.limit, true) : null, closeDay: Number(payload.closeDay), dueDay: Number(payload.dueDay) });
      await afterSave('Cartão cadastrado.');
    });
}
function inviteDialog() {
  simpleDialog('Convidar participante', field('Nome', input('name', '', 'required maxlength="60"'), true) + field('E-mail', input('email', '', 'type="email" required maxlength="254"'), true), 'Gerar convite', async payload => {
    const { code } = await request('members', 'POST', payload);
    showDialog('Convite de uso único', `<p>Envie o endereço do site e este código por um canal privado. O código vence em 24 horas.</p><p class="notice-box secret">${esc(code)}</p>${action('Fechar', 'close')}`);
    await load();
  });
}

function renderAuth(stage = 'login', setup = {}) {
  const login = stage === 'login';
  const start = stage === 'invite';
  const fieldsMarkup = login ? field('E-mail', input('email', '', 'required type="email" autocomplete="username"')) : '';
  const password = start ? '' : field('Senha', input('password', '', `required type="password" maxlength="256" autocomplete="${login ? 'current-password' : 'new-password'}"${login ? '' : ' minlength="12"'}`));
  const otp = start ? '' : field('Código de 6 dígitos', input('otp', '', 'required inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6"'));
  const remember = start ? '' : '<label class="inline-check"><input type="checkbox" name="remember">Manter conectado por 7 dias neste dispositivo</label>';
  const setupHint = login ? 'Use seu e-mail, sua senha e o código do autenticador.' : start ? 'Digite o código de uso único que você recebeu.' : 'Escaneie o QR code com seu autenticador. Depois, digite o código de 6 dígitos que ele mostrar.';
  app.innerHTML = `<main class="auth-shell"><section class="auth panel">${brand()}<h1>${login ? 'Entrar no orçamento' : 'Ativar acesso'}</h1><p class="muted">${setupHint}</p>
    ${stage === 'finish' ? `<div class="notice-box"><strong>${esc(setup.email)}</strong><img class="activation-qr" src="${esc(setup.qr)}" width="204" height="204" alt="QR code para configurar o autenticador"><details><summary>Configurar sem QR code</summary><p>Insira esta chave no autenticador e escolha a opção baseada em tempo.</p><code class="secret">${esc(setup.secret)}</code></details></div>` : ''}
    <form><div class="fields">${fieldsMarkup}${start ? field('Código de convite', input('invitation', '', 'required autocomplete="off" autocapitalize="none" spellcheck="false"')) : ''}${password}${otp}${remember}</div>
    <div class="form-error" role="alert" hidden></div><button type="submit" class="button primary">${login ? 'Entrar' : start ? 'Continuar' : 'Ativar conta'}</button></form>
    ${action(login ? 'Tenho um convite' : 'Voltar ao login', login ? 'activation' : 'auth', 'link')}${themePicker()}</section></main>`;
  formHandler(app.querySelector('form'), async payload => {
    if (start) {
      const result = await request('activate/start', 'POST', payload);
      renderAuth('finish', { ...result, invitation: payload.invitation });
      return;
    }
    session = await request(login ? 'login' : 'activate/finish', 'POST', { ...payload, invitation: setup.invitation, remember: payload.remember === 'on' });
    await load();
  });
}

async function load() {
  const revision = ++loadVersion;
  const previousReport = data;
  const fetchSettings = view === 'settings';
  try {
    const results = await Promise.all([
      request(`data${selectedMonth ? `?month=${selectedMonth}` : ''}`),
      fetchSettings ? request('audit') : [],
      fetchSettings && session.user.role === 'admin' && !session.demo ? request('members') : []
    ]);
    if (revision !== loadVersion) return;
    [data, auditRows, members] = results;
    selectedMonth = data.month;
    const nextWealth = view === 'history' && historyView === 'wealth' && data.month <= data.today.slice(0,7)
      ? await request(`patrimonio?month=${data.month}`) : null;
    const nextInvestments = view === 'investments' ? await request(`investimentos?month=${data.month}`) : null;
    if (revision !== loadVersion) return;
    wealth = nextWealth;
    investmentData = nextInvestments;
    const changedMonth = Boolean(previousReport && previousReport.month !== data.month);
    if (changedMonth) { expandedInvoice = false; billReceipt = null; }
    animateMonth = changedMonth && view === 'month';
    render();
    if (animateMonth) animateAmounts([['overview-balance', previousReport.balance, data.balance], ['overview-forecast', previousReport.projected, data.projected]]);
    if (view === 'bills' && billReceipt && previousReport) animateAmounts([['bill-balance', previousReport.balance, data.balance], ['bill-pending', pendingBillsAmount(previousReport), pendingBillsAmount(data)]]);
    animateMonth = false;
    drawWealthChart();
    if (investmentData?.due) updateInvestmentQuotes(revision).catch(() => {});
  } catch (error) {
    if (error.status !== 401) throw error;
    if (revision !== loadVersion) return;
    data = null;
    auditRows = [];
    members = [];
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
    renderAuth();
  }
}
function changeMonth(n) {
  const [y, m] = selectedMonth.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
  if (/^20\d\d-\d\d$/.test(next)) selectedMonth = next;
  return load();
}

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const { action: task, value } = button.dataset;
  try {
    if (task === 'close') dialog.close();
    if (task === 'activation') renderAuth('invite');
    if (task === 'auth') renderAuth();
    if (task === 'logout') {
      await request('logout', 'POST', {});
      session = data = selectedMonth = null;
      auditRows = [];
      members = [];
      view = 'month';
      dialog.replaceChildren();
      renderAuth();
    }
    if (task === 'nav') { if (view !== value) billReceipt = null; view = value; await load(); window.scrollTo(0, 0); }
    if (task === 'bill-view') { billView = value; render(); document.querySelector('[data-action="bill-view"][aria-pressed="true"]')?.focus(); }
    if (task === 'expand-invoice') {
      expandedInvoice = !expandedInvoice;
      button.setAttribute('aria-expanded', String(expandedInvoice));
      const preview = document.querySelector('#upcoming-invoice');
      preview.inert = !expandedInvoice;
      preview.dataset.open = String(expandedInvoice);
    }
    if (task === 'history-mode') { historyView = value; await load(); }
    if (task === 'asset-view') { assetView = value; render(); drawWealthChart(); }
    if (task === 'edit-wealth') editWealth();
    if (task === 'investment-entry') investmentDialog(value);
    if (task === 'investment-buy') investmentDialog('buy', value);
    if (task === 'investment-manual') investmentDialog('manual', value);
    if (task === 'investment-refresh') { button.disabled = true; try { await updateInvestmentQuotes(loadVersion, true); } finally { button.disabled = false; } }
    if (task === 'investment-delete') simpleDialog('Excluir movimentação', '<p class="wide muted">A exclusão recalcula a carteira e o total de proventos do mês.</p>', 'Excluir', async () => {
      await request('investimentos', 'DELETE', { id: value });
      await afterSave('Movimentação excluída.');
    });
    if (task === 'month') await changeMonth(Number(value));
    if (task === 'jump') simpleDialog('Ir para mês', field('Mês', input('month', data.month, 'type="month" required placeholder="AAAA-MM"'), true), 'Abrir mês', async payload => {
      if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(payload.month)) throw new Error('Informe um mês válido no formato AAAA-MM.');
      selectedMonth = payload.month;
      dialog.close();
      await load();
    });
    if (task === 'detail') await showDetail(value);
    if (task === 'view-invoice') { dialog.close(); view = 'cards'; selectedMonth = value; await load(); window.scrollTo(0, 0); }
    if (task === 'goto-month') { selectedMonth = value; await load(); window.scrollTo(0, 0); }
    if (task === 'add') entryDialog(null, view === 'bills' ? { type: 'bill' } : {});
    if (task === 'edit') entryDialog(data.entries.find(entry => entry.id === value));
    if (task === 'export') exportHistory();
    if (task === 'opening') openingDialog();
    if (task === 'card') cardDialog();
    if (task === 'import-cresol') cresolImport();
    if (task === 'card-limit') cardLimitDialog(data.cards.find(card => card.id === value));
    if (task === 'invite') inviteDialog();
    if (task === 'pay-bill') entryDialog(data.entries.find(entry => entry.id === value), { mode: 'pay-bill', paidDate: data.today, method: 'Pix' });
    if (task === 'pay-invoice') {
      const invoice = data.invoiceList.find(item => item.key === value);
      entryDialog(null, { type: 'payment', amount: invoice.outstanding, description: `Pagamento · ${cardName(invoice.cardId)}`, cardId: invoice.cardId, invoice: invoice.month });
    }
    if (task === 'copy-bills') {
      const { count } = await request('bills/copy', 'POST', { month: data.month });
      await afterSave(count === 1 ? 'Uma conta copiada.' : count ? `${count} contas copiadas.` : 'Nenhuma conta nova para copiar.');
    }
    if (task === 'delete' || task === 'revoke') {
      const removing = task === 'delete';
      simpleDialog(removing ? 'Excluir lançamento?' : 'Revogar acesso?', `<p class="wide muted">${removing ? 'O lançamento sairá dos relatórios e a exclusão ficará no histórico de alterações.' : 'A pessoa perderá acesso ao orçamento. Os lançamentos que ela registrou serão mantidos.'}</p>`, removing ? 'Excluir lançamento' : 'Revogar acesso', async () => {
        const entry = data.entries.find(item => item.id === value);
        await request(removing ? 'entries' : 'members', 'DELETE', { id: value, version: removing ? entry.version || 0 : undefined });
        await afterSave(removing ? 'Lançamento excluído.' : 'Acesso revogado.');
      });
    }
    if (task === 'more-audit') {
      const older = await request(`audit?before=${auditRows.at(-1).seq}`);
      if (!older.length) { button.remove(); return; }
      auditRows.push(...older);
      document.querySelector('#audit-list').innerHTML = auditList();
    }
  } catch (error) { notify(error.message); }
});
document.addEventListener('input', event => {
  if (!event.target.id.startsWith('filter-')) return;
  filters[event.target.id.slice(7)] = event.target.value;
  document.querySelector('#history-list').innerHTML = historyList();
});
document.addEventListener('change', event => {
  if (event.target.id === 'investment-filter') { investmentFilter = event.target.value; render(); document.querySelector('#investment-filter')?.focus(); return; }
  if (event.target.id !== 'theme-preference' || !Object.hasOwn(themeOptions, event.target.value)) return;
  theme = event.target.value;
  try { localStorage.setItem('em-comum-theme', theme); } catch { /* Keep the selection for the current page. */ }
  applyTheme();
  drawWealthChart();
});
dialog.addEventListener('close', () => { if (!dialog.open) dialog.replaceChildren(); });
window.addEventListener('pageshow', event => { if (event.persisted) window.location.reload(); });

try {
  session = await request('session');
  if (session.user) await load();
  else renderAuth();
} catch (error) {
  app.innerHTML = `<p class="loading" role="alert">${esc(error.message)}</p>`;
}
