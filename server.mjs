import { createServer } from 'node:http';
import { createHash, createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync, backup } from 'node:sqlite';
import { execFile } from 'node:child_process';
import QRCode from 'qrcode';
import { categories, methods, today, dateValid, monthValid, monthOffset, monthDay, firstInvoice, invoices, cashEffect, summarize } from './finance.mjs';
import { investmentPositions, marketQuote, payoutTypes, securityTypes, validSymbol } from './investments.mjs';

const mode = process.argv[2];
const demo = mode === 'demo';
const port = Number(process.env.PORT || 3100);
const origin = demo ? `http://127.0.0.1:${port}` : process.env.APP_ORIGIN || `http://127.0.0.1:${port}`;
const secure = new URL(origin).protocol === 'https:';
const loopback = origin === `http://127.0.0.1:${port}`;
const cookieName = secure ? '__Host-emcomum' : 'emcomum';
const dataDir = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : fileURLToPath(new URL('./data/', import.meta.url));
if (!demo) mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(demo ? ':memory:' : join(dataDir, 'orcamento.sqlite'));
db.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1, password TEXT, secret TEXT, invitation TEXT, expires INTEGER, last_step INTEGER NOT NULL DEFAULT -1);
  CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS cards (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, at TEXT NOT NULL, detail TEXT NOT NULL);`);

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const token = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const load = table => db.prepare(`SELECT data FROM ${table}`).all().map(row => JSON.parse(row.data));
const get = (table, key) => {
  const row = db.prepare(`SELECT data FROM ${table} WHERE ${table === 'settings' ? 'key' : 'id'}=?`).get(key);
  return row ? JSON.parse(row.data) : null;
};
const put = (table, key, value) => db.prepare(`INSERT OR REPLACE INTO ${table} VALUES (?, ?)`).run(key, JSON.stringify(value));
const state = () => ({ entries: load('entries'), cards: load('cards'), opening: get('settings', 'opening') });
const investmentLedger = () => get('settings', 'investment-ledger') || { entries: [], manual: {} };
const investmentQuotes = () => get('settings', 'investment-quotes') || {};
let refreshingInvestments;
db.prepare('INSERT OR IGNORE INTO settings VALUES (?,?)').run('opening', JSON.stringify({ date: `${today().slice(0, 7)}-01`, amount: 0, name: 'Conta principal' }));

function transaction(work) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

function audit(user, action, detail) {
  db.prepare('INSERT INTO audit (actor, action, at, detail) VALUES (?, ?, ?, ?)').run(user.name, action, new Date().toISOString(), JSON.stringify(detail));
}

function readInvestments(month) {
  const ledger = investmentLedger(), quotes = investmentQuotes();
  const positions = investmentPositions(ledger.entries).filter(item => item.quantity > 0).map(item => {
    const auto = quotes[item.symbol]?.quote;
    const manual = ledger.manual[item.symbol];
    return { ...item, quote: auto && (!manual || auto.time >= manual.time) ? auto : manual || null };
  });
  const income = ledger.entries.filter(item => item.kind === 'income' && item.date.startsWith(month));
  const entries = ledger.entries.filter(item => item.date.startsWith(month));
  const symbols = [...new Set(ledger.entries.map(item => item.symbol))];
  const day = today();
  const due = Object.values(quotes).filter(item => item.attempt === day).length < 25 && positions.some(item => quotes[item.symbol]?.attempt !== day);
  return { positions, income, entries, symbols, due, configured: Boolean(process.env.BRAPI_TOKEN) };
}

function refreshInvestments() {
  if (refreshingInvestments) return refreshingInvestments;
  const quotes = investmentQuotes(), day = today();
  const remaining = Math.max(0, 25 - Object.values(quotes).filter(item => item.attempt === day).length);
  const positions = investmentPositions(investmentLedger().entries).filter(item => item.quantity > 0 && quotes[item.symbol]?.attempt !== day).slice(0, remaining);
  refreshingInvestments = (async () => {
    for (const position of positions) {
      const publicSymbol = ['PETR4', 'VALE3', 'ITUB4', 'MGLU3', 'HGLG11', 'MXRF11'].includes(position.symbol);
      let quote = null;
      if (process.env.BRAPI_TOKEN || publicSymbol) {
        try { quote = await marketQuote(position, process.env.BRAPI_TOKEN); } catch { /* Preserve the previous price. */ }
      }
      quotes[position.symbol] = { attempt: day, quote: quote || quotes[position.symbol]?.quote || null };
    }
    put('settings', 'investment-quotes', quotes);
  })().finally(() => { refreshingInvestments = null; });
  return refreshingInvestments;
}

function invite({ email, name }, role) {
  email = text(email, 254).toLowerCase();
  name = text(name, 60);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name) fail('Informe um nome e um e-mail válidos.');
  const existing = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if (existing?.active && existing.password) fail('Essa conta já está ativa.');
  if (existing && existing.role !== role) fail('Esse e-mail tem outra função.');
  if (role === 'member' && db.prepare("SELECT 1 FROM users WHERE role='member' AND active=1 AND email<>?").get(email)) fail('Revogue o acesso do outro participante antes de convidar uma nova conta.');
  const code = token();
  if (existing) db.prepare('UPDATE users SET name=?, active=1, password=NULL, secret=NULL, last_step=-1, invitation=?, expires=? WHERE id=?').run(name, hash(code), Date.now() + 86_400_000, existing.id);
  else db.prepare('INSERT INTO users (id,email,name,role,invitation,expires) VALUES (?,?,?,?,?,?)').run(randomUUID(), email, name, role, hash(code), Date.now() + 86_400_000);
  return code;
}

if (mode === 'invite-admin') {
  if (db.prepare("SELECT 1 FROM users WHERE role='admin' AND email<>?").get((process.argv[3] || '').toLowerCase())) fail('Já existe uma conta administradora.');
  console.log(`Código de ativação de uso único (24 horas): ${invite({ email: process.argv[3], name: process.argv[4] }, 'admin')}`);
  process.exit(0);
}
if (mode === 'reset-admin') {
  const email = text(process.argv[3], 254).toLowerCase();
  const account = db.prepare("SELECT * FROM users WHERE role='admin' AND email=?").get(email);
  if (!account || process.argv[4] !== '--confirm') fail('Informe o e-mail da administração e --confirm para invalidar a senha, o autenticador e as sessões.');
  const code = transaction(() => {
    db.prepare('UPDATE users SET active=0 WHERE id=?').run(account.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(account.id);
    const next = invite(account, 'admin');
    audit(account, 'Acesso administrativo redefinido', { description: account.name });
    return next;
  });
  console.log(`Código de ativação de uso único (24 horas): ${code}`);
  process.exit(0);
}
if (mode === 'backup') {
  if (!process.argv[3]) fail('Informe o caminho de um novo arquivo de backup.');
  const { existsSync } = await import('node:fs');
  if (existsSync(process.argv[3])) fail('O arquivo de destino já existe.');
  await backup(db, process.argv[3]);
  console.log('Backup concluído. Guarde o arquivo em armazenamento criptografado.');
  process.exit(0);
}
if (!secure && !loopback) fail('APP_ORIGIN precisa ser HTTPS fora do acesso local.');
if (new URL(origin).origin !== origin) fail('APP_ORIGIN deve conter somente o protocolo, domínio e porta, sem barra final.');

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(bytes) {
  const bits = [...bytes].map(byte => byte.toString(2).padStart(8, '0')).join('');
  return bits.match(/.{1,5}/g).map(chunk => alphabet[parseInt(chunk.padEnd(5, '0'), 2)]).join('');
}
function totpStep(secret, code, after = -1) {
  if (!secret || !/^\d{6}$/.test(code)) return -1;
  const bits = [...secret].map(char => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(chunk => parseInt(chunk, 2)));
  const current = Math.floor(Date.now() / 30_000);
  for (const step of [current, current - 1, current + 1]) {
    if (step <= after) continue;
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const mac = createHmac('sha1', key).update(counter).digest();
    const expected = String((mac.readUInt32BE(mac.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(code))) return step;
  }
  return -1;
}
function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(password, salt, 64, { N: 32768, maxmem: 64 * 1024 * 1024 }).toString('hex')}`;
}
const dummyPassword = passwordHash(token());
function passwordMatches(password, stored = dummyPassword) {
  return timingSafeEqual(Buffer.from(passwordHash(password, stored.split(':')[0])), Buffer.from(stored));
}

function sessionKey(req) { return req.headers.cookie?.split('; ').find(piece => piece.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1); }
function setSession(res, user, remember) {
  const sessionSeconds = remember === true ? 7 * 24 * 3600 : 12 * 3600;
  const value = token();
  db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(hash(value), user.id, Date.now() + sessionSeconds * 1000);
  res.setHeader('Set-Cookie', `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionSeconds}${secure ? '; Secure' : ''}`);
}
const demoUser = { id: 'demo', name: 'Rafael', role: 'admin' };
function currentUser(req) {
  if (demo) return demoUser;
  const value = sessionKey(req);
  if (!value) return null;
  return db.prepare('SELECT users.id, users.name, users.role FROM sessions JOIN users ON users.id=sessions.user_id WHERE token=? AND sessions.expires>? AND users.active=1').get(hash(value), Date.now());
}
const attempts = new Map();
function rateLimit(key, max) {
  const now = Date.now();
  for (const [name, row] of attempts) if (row.until <= now) attempts.delete(name);
  if (!attempts.has(key) && attempts.size >= 4096) fail('Tente novamente mais tarde.', 429);
  const row = attempts.get(key) || { until: now + 600_000, count: 0 };
  if (row.count >= max) fail('Muitas tentativas. Aguarde dez minutos.', 429);
  row.count++;
  attempts.set(key, row);
}
function pending(input) {
  const code = text(input.invitation, 100);
  const user = db.prepare('SELECT * FROM users WHERE invitation=? AND expires>? AND active=1').get(hash(code), Date.now());
  if (!user) fail('Código inválido ou expirado.', 401);
  return user;
}

function validateEntry(input, existing, user) {
  const { entries, cards } = state();
  const { type, amount, date } = input;
  const description = text(input.description, 120);
  if (!['income', 'expense', 'credit', 'bill', 'payment', 'refund'].includes(type) || (existing && existing.type !== type)) fail('Tipo de lançamento inválido.');
  if (!integer(amount, 1, 999_999_999) || !dateValid(date) || !description || (type !== 'bill' && date > today())) fail('Confira a descrição, a data e o valor.');
  const entry = { id: existing?.id || randomUUID(), version: (existing?.version || 0) + 1, type, amount, date, description, category: text(input.category, 40), actor: existing?.actor || user.name, updatedBy: user.name };
  if (type !== 'payment' && type !== 'refund' && !categories.includes(entry.category)) fail('Escolha uma categoria.');
  if (['income', 'expense', 'bill', 'payment'].includes(type)) {
    entry.method = text(input.method, 25);
    if ((type !== 'bill' || input.paidDate) && !methods.includes(entry.method)) fail('Escolha a forma de pagamento.');
  }
  if (type === 'bill') {
    entry.paidDate = input.paidDate || '';
    if (entry.paidDate && (!dateValid(entry.paidDate) || entry.paidDate > today())) fail('Confira a data do pagamento.');
    entry.recurring = input.recurring === true;
    entry.series = existing?.series || entry.id;
    entry.dueDay = existing?.date === date ? existing.dueDay || Number(date.slice(-2)) : Number(date.slice(-2));
  }
  if (type === 'credit' || type === 'payment') {
    const card = cards.find(item => item.id === input.cardId);
    if (!card) fail('Escolha um cartão.');
    entry.cardId = card.id;
    entry.invoice = input.invoice || firstInvoice(date, card);
    if (!monthValid(entry.invoice)) fail('Informe a fatura inicial.');
    if (type === 'credit') {
      if (!integer(input.parts, 1, 36) || input.parts > amount || entry.invoice < date.slice(0, 7) || !monthValid(monthOffset(entry.invoice, input.parts - 1))) fail('Confira o parcelamento e a primeira fatura.');
      entry.parts = input.parts;
    } else {
      const invoice = invoices(entries.filter(item => item.id !== entry.id), cards).find(item => item.cardId === card.id && item.month === entry.invoice);
      if (!invoice || amount > invoice.outstanding) fail('O pagamento excede o valor em aberto na fatura.');
      entry.category = 'Fatura';
    }
  }
  if (type === 'refund') {
    const original = entries.find(item => item.id === input.originalId && ['expense', 'credit'].includes(item.type));
    const refunded = entries.filter(item => item.originalId === input.originalId && item.id !== entry.id).reduce((sum, item) => sum + item.amount, 0);
    if (!original || refunded + amount > original.amount || date < original.date) fail('Confira a data e o valor disponível para estorno.');
    entry.originalId = original.id;
    entry.category = original.category;
    entry.cardId = original.cardId || '';
    entry.method = original.method || '';
    if (entry.cardId) {
      entry.invoice = input.invoice || firstInvoice(date, cards.find(card => card.id === entry.cardId));
      if (!monthValid(entry.invoice) || entry.invoice < date.slice(0, 7)) fail('Informe a fatura que recebeu o estorno.');
    }
  }
  if (existing) {
    if (existing.importSource) {
      if (entry.parts !== 1) fail('Este lançamento representa apenas a parcela que consta na fatura importada.');
      entry.importSource = existing.importSource;
      entry.importInstallment = existing.importInstallment;
    }
    const refunds = entries.filter(item => item.originalId === existing.id);
    if (refunds.length && (refunds.reduce((sum, item) => sum + item.amount, 0) > amount || refunds.some(item => item.date < date) || existing.cardId !== entry.cardId || existing.category !== entry.category || existing.method !== entry.method)) fail('Há estornos vinculados. Confira esses registros antes de alterar a compra.');
  }
  return entry;
}

function seed() {
  const now = today();
  const previous = monthOffset(now.slice(0, 7), -1);
  const card = { id: 'card', name: 'Cartão principal', holder: 'Rafael', closeDay: 18, dueDay: 26, limit: 500_000 };
  put('cards', card.id, card);
  put('settings', 'opening', { date: `${previous}-01`, amount: 185000, name: 'Conta principal' });
  function insert(type, amount, description, category, day, extra = {}, month = now.slice(0, 7)) {
    const id = randomUUID();
    put('entries', id, { id, type, amount, description, category, date: monthDay(month, month === now.slice(0, 7) && type !== 'bill' ? Math.min(day, Number(now.slice(-2))) : day), actor: extra.actor || 'Rafael', method: 'Pix', ...extra });
  }
  insert('income', 480000, 'Salário recebido', 'Salário', 4, {}, previous);
  insert('income', 235000, 'Aporte da Marina', 'Aporte ao orçamento', 6, { actor: 'Marina' }, previous);
  insert('expense', 410000, 'Despesas registradas', 'Outros', 15, {}, previous);
  insert('income', 525000, 'Salário recebido', 'Salário', 5);
  insert('income', 218000, 'Aporte da Marina', 'Aporte ao orçamento', 6, { actor: 'Marina' });
  insert('expense', 28640, 'Supermercado', 'Alimentação', 22, { method: 'Débito' });
  insert('expense', 8500, 'Combustível', 'Transporte', 24);
  insert('expense', 12990, 'Jantar de sábado', 'Lazer', 25, { actor: 'Marina', method: 'Débito' });
  insert('bill', 195000, 'Aluguel', 'Moradia', 7, { paidDate: monthDay(now.slice(0, 7), Math.min(7, Number(now.slice(-2)))), recurring: true });
  insert('bill', 11990, 'Internet', 'Assinaturas', 28, { recurring: true, method: '' });
  insert('credit', 69870, 'Compras para casa', 'Compras', 13, { cardId: card.id, invoice: now.slice(0, 7), parts: 3 });
  insert('credit', 14990, 'Farmácia', 'Saúde', 17, { cardId: card.id, invoice: now.slice(0, 7), parts: 1, actor: 'Marina' });
}
if (demo) seed();

async function body(req, limit = 16_384) {
  if (req.headers['content-type'] !== 'application/json') fail('Formato de requisição inválido.', 415);
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) fail('Requisição muito grande.', 413);
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString());
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch { /* handled below */ }
  fail('Dados inválidos.');
}

const previews = new Map();
function parseCresol(file) {
  return new Promise((resolve, reject) => {
    const script = fileURLToPath(new URL('./cresol_pdf.py', import.meta.url));
    const child = execFile(process.env.CRESOL_PYTHON || 'python', [script], { timeout: 12_000, windowsHide: true, maxBuffer: 256_000 }, (error, output) => {
      if (error) return reject(Object.assign(new Error('Não foi possível ler a tabela. Use o PDF original baixado no Cresol Cartões.'), { status: 422 }));
      try { resolve(JSON.parse(output)); } catch (problem) { reject(problem); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(file);
  });
}

async function api(req, res, url) {
  const path = url.pathname;
  const method = req.method;
  const write = ['POST', 'PUT', 'DELETE'].includes(method);
  if (write && req.headers.origin !== origin) fail('Origem da requisição inválida.', 403);
  const upload = path === '/api/cresol/preview' && method === 'POST';
  if (upload && !currentUser(req)) fail('Entre para continuar.', 401);
  const input = write ? await body(req, upload ? 7_000_000 : undefined) : {};
  const user = currentUser(req);
  if (path === '/api/session' && method === 'GET') return { user, demo };
  if (!demo && path === '/api/login' && method === 'POST') {
    const email = text(input.email, 254).toLowerCase();
    rateLimit(`login:${req.socket.remoteAddress}`, 40);
    rateLimit(`email:${email}`, 10);
    const account = db.prepare('SELECT * FROM users WHERE email=? AND active=1').get(email);
    const valid = passwordMatches(text(input.password, 256), account?.password || dummyPassword);
    const step = totpStep(account?.secret, text(input.otp, 6), account?.last_step);
    if (!valid || !account?.password || step < 0) fail('Confira e-mail, senha e código do autenticador.', 401);
    db.prepare('UPDATE users SET last_step=? WHERE id=?').run(step, account.id);
    attempts.delete(`email:${email}`);
    setSession(res, account, input.remember);
    return { user: { id: account.id, name: account.name, role: account.role }, demo };
  }
  if (!demo && path.startsWith('/api/activate/') && method === 'POST') {
    rateLimit(`activate:${req.socket.remoteAddress}`, 24);
    const account = pending(input);
    if (path === '/api/activate/start') {
      const secret = account.secret || base32(randomBytes(20));
      db.prepare('UPDATE users SET secret=? WHERE id=?').run(secret, account.id);
      const issuer = 'Em Comum';
      const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account.email)}`;
      const query = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: '6', period: '30' });
      const qr = await QRCode.toDataURL(`otpauth://totp/${label}?${query}`, { scale: 6 });
      return { email: account.email, secret, qr };
    }
    if (path === '/api/activate/finish') {
      const password = typeof input.password === 'string' ? input.password : '';
      if (password.length < 12 || password.length > 256 || password !== password.trim()) fail('Use uma senha de 12 a 256 caracteres, sem espaços nas pontas.');
      const step = totpStep(account.secret, text(input.otp, 6));
      if (step < 0) fail('Confira o código do autenticador.');
      db.prepare('UPDATE users SET password=?, invitation=NULL, expires=NULL, last_step=? WHERE id=?').run(passwordHash(password), step, account.id);
      setSession(res, account, input.remember);
      if (account.role === 'admin') {
        try { unlinkSync(join(dataDir, 'Primeiro acesso.txt')); }
        catch (error) { if (error.code !== 'ENOENT') console.error('Não foi possível remover o arquivo de ativação.'); }
      }
      return { user: { id: account.id, name: account.name, role: account.role }, demo };
    }
  }
  if (!user) fail('Entre para continuar.', 401);
  if (path === '/api/investimentos' && ['GET', 'POST', 'DELETE'].includes(method)) {
    if (method === 'GET') {
      const month = url.searchParams.get('month') || today().slice(0, 7);
      if (!monthValid(month)) fail('Mês inválido.');
      return readInvestments(month);
    }
    return transaction(() => {
      const ledger = investmentLedger();
      const id = text(input.id, 40);
      const existing = ledger.entries.find(item => item.id === id);
      if (method === 'DELETE') {
        if (!existing) fail('Movimentação não encontrada.', 404);
        ledger.entries = ledger.entries.filter(item => item.id !== id);
        try { investmentPositions(ledger.entries); } catch (error) { fail(error.message); }
        if (existing.kind === 'buy' && !ledger.entries.some(item => item.kind === 'buy' && item.symbol === existing.symbol) && ledger.entries.some(item => item.kind === 'income' && item.symbol === existing.symbol)) fail('Exclua os proventos desse ativo antes de remover a última compra.');
        audit(user, 'Movimentação de investimento excluída', { before: existing });
      } else {
        if (!/^[a-f0-9-]{36}$/i.test(id)) fail('Identificador de operação inválido.');
        if (existing) return { saved: true };
        const symbol = text(input.symbol, 8).toUpperCase();
        if (!validSymbol(symbol) || !dateValid(input.date) || input.date > today() || !integer(input.amount, 1, 999_999_999)) fail('Confira o ativo, a data e o valor.');
        const entry = { id, symbol, date: input.date, amount: input.amount, kind: input.kind };
        const asset = ledger.entries.find(item => item.symbol === symbol && item.kind === 'buy');
        if (input.kind === 'income') {
          if (!asset || !payoutTypes.includes(input.payout)) fail('Escolha um ativo registrado e um tipo de provento.');
          entry.payout = input.payout;
        } else {
          if (!['buy', 'sell'].includes(input.kind) || !integer(input.quantity, 1, 1_000_000)) fail('Informe uma quantidade válida.');
          entry.quantity = input.quantity;
          entry.type = asset?.type || input.type;
          if (!securityTypes.includes(entry.type)) fail('Escolha o tipo de ativo.');
        }
        ledger.entries.push(entry);
        let positions;
        try { positions = investmentPositions(ledger.entries); } catch (error) { fail(error.message); }
        if (positions.filter(item => item.quantity > 0).length > 25) fail('A atualização gratuita comporta até 25 ativos em carteira.');
        audit(user, 'Movimentação de investimento registrada', { after: entry });
      }
      put('settings', 'investment-ledger', ledger);
      return { saved: true };
    });
  }
  if (path === '/api/investimentos/cotacoes' && method === 'POST') {
    await refreshInvestments();
    if (!currentUser(req)) fail('Entre para continuar.', 401);
    return readInvestments(monthValid(input.month) ? input.month : today().slice(0, 7));
  }
  if (path === '/api/investimentos/cotacao-manual' && method === 'PUT') {
    const symbol = text(input.symbol, 8).toUpperCase();
    if (!validSymbol(symbol) || !dateValid(input.date) || input.date > today() || !integer(input.amount, 1, 999_999_999)) fail('Confira a data e a cotação.');
    return transaction(() => {
      const ledger = investmentLedger();
      if (!ledger.entries.some(item => item.symbol === symbol && item.kind === 'buy')) fail('Ativo não encontrado.', 404);
      const quote = { cents: input.amount, time: Date.parse(`${input.date}T00:00:00-03:00`), source: 'manual' };
      audit(user, 'Cotação manual registrada', { description: symbol, before: ledger.manual[symbol], after: quote });
      ledger.manual[symbol] = quote;
      put('settings', 'investment-ledger', ledger);
      return { saved: true };
    });
  }
  if (path === '/api/patrimonio' && ['GET', 'PUT'].includes(method)) {
    const month = method === 'GET' ? url.searchParams.get('month') : input.month;
    if (!monthValid(month) || month > today().slice(0, 7)) fail('Escolha o mês atual ou um mês anterior.');
    const key = `patrimonio:${month}`;
    if (method === 'PUT') {
      if (!Array.isArray(input.items) || input.items.length > 30) fail('Registre até 30 itens no mês.');
      const readAmount = (amount, required = false) => {
        if (amount == null && !required) return null;
        if (!integer(amount, 0, 999_999_999)) fail('Confira os valores informados.');
        return amount;
      };
      const items = input.items.map(item => {
        const name = text(item?.name, 60);
        if (!name || !['reserve', 'investment', 'property', 'debt'].includes(item.type)) fail('Informe um nome e um tipo para cada item.');
        return { name, type: item.type, amount: readAmount(item.amount, true), statement: item.type === 'property' || item.type === 'debt' ? null : readAmount(item.statement) };
      });
      const statement = input.statement == null ? null : input.statement;
      if (statement !== null && !integer(statement, -999_999_999, 999_999_999)) fail('Confira o saldo do extrato.');
      const checkedDate = input.checkedDate || null;
      const investmentReturn = input.investmentReturn ?? null;
      if (investmentReturn !== null && !integer(investmentReturn, -999_999_999, 999_999_999)) fail('Confira o rendimento informado.');
      if (checkedDate && (!dateValid(checkedDate) || !checkedDate.startsWith(month) || checkedDate > today())) fail('Informe uma data de conferência dentro do mês.');
      if ((statement !== null || items.some(item => item.statement !== null)) && !checkedDate) fail('Informe a data do extrato usado na conferência.');
      return transaction(() => {
        const before = get('settings', key);
        if ((before?.version ?? 0) !== input.version) fail('O patrimônio deste mês foi alterado. Atualize a página e tente novamente.', 409);
        const snapshot = { items, statement, checkedDate, investmentReturn, version: input.version + 1 };
        audit(user, 'Patrimônio mensal atualizado', { month, before, after: snapshot });
        put('settings', key, snapshot);
        return snapshot;
      });
    }
    const budget = state();
    const current = today();
    const points = Array.from({ length: 6 }, (_, index) => monthOffset(month, index - 5)).filter(monthValid).map(period => {
      const snapshot = get('settings', `patrimonio:${period}`);
      const asOf = period < current.slice(0, 7) ? monthDay(period, 31) : current;
      const balance = summarize(budget, period, current).balance;
      const cardDebt = invoices(budget.entries.filter(entry => entry.date <= asOf), budget.cards).reduce((sum, invoice) => sum + invoice.outstanding, 0);
      const values = { reserve: 0, investment: 0, property: 0, debt: 0 };
      for (const item of snapshot?.items || []) values[item.type] += item.amount;
      const assets = balance === null ? null : Math.max(0, balance) + values.reserve + values.investment + values.property;
      const debts = cardDebt + values.debt + Math.max(0, -(balance ?? 0));
      return { month: period, balance, cardDebt, values, assets, debts, net: snapshot && assets !== null ? assets - debts : null };
    });
    const snapshot = get('settings', key);
    const checkedBalance = snapshot?.checkedDate ? summarize(budget, month, snapshot.checkedDate).balance : null;
    return { points, snapshot, checkedBalance, previousItems: monthValid(monthOffset(month, -1)) ? get('settings', `patrimonio:${monthOffset(month, -1)}`)?.items || [] : [] };
  }
  if (upload) {
    if (!get('cards', text(input.cardId, 40))) fail('Selecione o cartão da fatura.');
    rateLimit(`pdf:${user.id}`, 8);
    if (typeof input.pdf !== 'string') fail('Selecione um PDF.');
    const file = Buffer.from(input.pdf, 'base64');
    if (file.length > 5_000_000 || file.subarray(0, 5).toString() !== '%PDF-') fail('Selecione um PDF de até 5 MB.');
    const statement = await parseCresol(file);
    if (!currentUser(req)) fail('Entre para continuar.', 401);
    const key = token();
    for (const [id, preview] of previews) if (preview.expires <= Date.now() || preview.userId === user.id) previews.delete(id);
    previews.set(key, { ...statement, userId: user.id, cardId: input.cardId, expires: Date.now() + 600_000 });
    const counts = new Map();
    const { entries, cards } = state();
    const invoice = invoices(entries, cards).find(item => item.cardId === input.cardId && item.month === statement.invoice);
    const rows = statement.rows.map(row => {
      const signature = `${input.cardId}/${statement.invoice}/${row.date}/${row.amount}/${row.description}/${row.installment || ''}`;
      const count = (counts.get(signature) || 0) + 1;
      counts.set(signature, count);
      const source = hash(`${signature}/${count}`);
      const duplicate = entries.some(item => item.importSource === source);
      const possible = invoice?.items.some(item => item.date === row.date && item.amount === row.amount);
      return { ...row, source, duplicate, possible };
    });
    previews.get(key).rows = rows;
    return { key, invoice: statement.invoice, matched: statement.matched, rows };
  }
  if (path === '/api/cresol/commit' && method === 'POST') {
    const preview = previews.get(text(input.key, 60));
    if (!preview || preview.userId !== user.id || preview.expires <= Date.now()) fail('A conferência expirou. Selecione o PDF novamente.', 409);
    if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > preview.rows.length) fail('Escolha os lançamentos que deseja importar.');
    const count = transaction(() => {
      const imported = new Set(load('entries').map(item => item.importSource));
      let saved = 0;
      for (const selection of input.rows) {
        if (!integer(selection?.index, 0, preview.rows.length - 1)) fail('Seleção inválida.');
        const row = preview.rows[selection.index];
        if (!row || row.amount <= 0) fail('Selecione somente compras com valor positivo.');
        if (imported.has(row.source)) continue;
        const entry = validateEntry({ type: 'credit', parts: 1, cardId: preview.cardId, invoice: preview.invoice, date: row.date, amount: row.amount, description: row.description, category: selection.category }, null, user);
        entry.importSource = row.source;
        entry.importInstallment = row.installment || '';
        put('entries', entry.id, entry);
        audit(user, 'Compra importada da fatura Cresol', { after: entry });
        imported.add(row.source);
        saved++;
      }
      return saved;
    });
    previews.delete(input.key);
    return { count };
  }
  if (path === '/api/logout' && method === 'POST') {
    const value = sessionKey(req);
    if (value) db.prepare('DELETE FROM sessions WHERE token=?').run(hash(value));
    res.setHeader('Set-Cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`);
    return {};
  }
  if (path === '/api/data' && method === 'GET') {
    const month = url.searchParams.get('month') || today().slice(0, 7);
    if (!monthValid(month)) fail('Mês inválido.');
    const snapshot = state();
    return { ...snapshot, ...summarize(snapshot, month), month, today: today(), categories, methods };
  }
  if (path === '/api/audit' && method === 'GET') {
    const after = Number(url.searchParams.get('before') || Number.MAX_SAFE_INTEGER);
    if (!integer(after, 1, Number.MAX_SAFE_INTEGER)) fail('Página inválida.');
    return db.prepare('SELECT * FROM audit WHERE seq<? ORDER BY seq DESC LIMIT 50').all(after).map(row => ({ ...row, detail: JSON.parse(row.detail) }));
  }
  if (path === '/api/opening' && method === 'PUT') {
    if (user.role !== 'admin') fail('Reservado para a administração.', 403);
    if (!dateValid(input.date) || input.date > today() || !integer(input.amount, -999_999_999, 999_999_999) || !text(input.name, 60)) fail('Confira o nome, o saldo e a data.');
    const opening = { date: input.date, amount: input.amount, name: text(input.name, 60), configured: true };
    return transaction(() => { audit(user, 'Saldo de abertura atualizado', { before: get('settings', 'opening'), after: opening }); put('settings', 'opening', opening); return opening; });
  }
  if (path === '/api/cards' && ['POST', 'PUT'].includes(method)) {
    const limit = input.limit ?? null;
    if (limit !== null && !integer(limit, 0, 999_999_999)) fail('Informe um limite válido em reais.');
    if (method === 'PUT') return transaction(() => {
      const previous = get('cards', text(input.id, 40));
      if (!previous) fail('Cartão não encontrado.', 404);
      const card = { ...previous, limit };
      put('cards', card.id, card);
      audit(user, 'Limite do cartão atualizado', { before: previous, after: card });
      return card;
    });
    if (!text(input.name, 60) || !integer(input.closeDay, 1, 31) || !integer(input.dueDay, 1, 31)) fail('Informe o apelido e os dias de fechamento e vencimento.');
    const card = { id: randomUUID(), name: text(input.name, 60), holder: text(input.holder, 60), closeDay: input.closeDay, dueDay: input.dueDay, limit };
    return transaction(() => { put('cards', card.id, card); audit(user, 'Cartão cadastrado', { after: card }); return card; });
  }
  if (path === '/api/members' && ['GET', 'POST', 'DELETE'].includes(method)) {
    if (user.role !== 'admin' || demo) fail('Reservado para a administração.', 403);
    if (method === 'GET') return db.prepare("SELECT id,name,email,CASE WHEN password IS NULL THEN 'Pendente' ELSE 'Ativo' END status FROM users WHERE role='member' AND active=1").all();
    if (method === 'POST') return transaction(() => { const code = invite(input, 'member'); audit(user, 'Convite emitido', { description: text(input.name, 60) }); return { code }; });
    return transaction(() => {
      const account = db.prepare("SELECT * FROM users WHERE id=? AND role='member' AND active=1").get(text(input.id, 40));
      if (!account) fail('Conta não encontrada.', 404);
      db.prepare('UPDATE users SET active=0, invitation=NULL, expires=NULL WHERE id=?').run(account.id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(account.id);
      audit(user, 'Acesso revogado', { description: account.name });
      return {};
    });
  }
  if (path === '/api/bills/copy' && method === 'POST') {
    if (!monthValid(input.month)) fail('Mês inválido.');
    return transaction(() => {
      const { entries } = state();
      const sourceMonth = monthOffset(input.month, -1);
      const bills = entries.filter(item => item.type === 'bill' && item.recurring && item.date.startsWith(sourceMonth));
      let count = 0;
      for (const bill of bills) {
        const series = bill.series || bill.id;
        if (entries.some(item => item.type === 'bill' && (item.series || item.id) === series && item.date.startsWith(input.month))) continue;
        const next = { ...bill, id: randomUUID(), version: 1, series, date: monthDay(input.month, bill.dueDay || Number(bill.date.slice(-2))), paidDate: '', method: '', actor: user.name, updatedBy: user.name };
        put('entries', next.id, next);
        audit(user, 'Conta recorrente copiada', { after: next });
        count++;
      }
      return { count };
    });
  }
  if (path === '/api/entries' && write) {
    return transaction(() => {
      const existing = method === 'POST' ? null : get('entries', text(input.id, 40));
      if (method !== 'POST' && !existing) fail('Lançamento não encontrado.', 404);
      if (existing && (existing.version || 0) !== input.version) fail('Este lançamento foi alterado. Atualize a página e tente novamente.', 409);
      if (method === 'DELETE') {
        if (load('entries').some(item => item.originalId === existing.id)) fail('Remova os estornos vinculados primeiro.');
        db.prepare('DELETE FROM entries WHERE id=?').run(existing.id);
        audit(user, 'Lançamento excluído', { before: existing });
        return {};
      }
      const requestId = text(input.requestId, 40);
      const hasRequestId = !existing && /^[a-f0-9-]{36}$/i.test(requestId);
      if (hasRequestId) {
        const duplicate = get('entries', requestId);
        if (duplicate) return duplicate;
      }
      const entry = validateEntry(input, existing, user);
      if (hasRequestId) {
        entry.id = requestId;
        if (entry.type === 'bill') entry.series = requestId;
      }
      put('entries', entry.id, entry);
      audit(user, existing ? 'Lançamento corrigido' : 'Lançamento registrado', { before: existing, after: entry });
      return entry;
    });
  }
  fail('Página não encontrada.', 404);
}

const assets = new Map([
  ['/', ['index.html', 'text/html']], ['/app.css', ['app.css', 'text/css']], ['/app.js', ['app.js', 'text/javascript']],
  ['/favicon.png', ['favicon.png', 'image/png']], ['/apple-touch-icon.png', ['apple-touch-icon.png', 'image/png']]
].map(([url, [file, mime]]) => [url, { data: readFileSync(new URL(`./public/${file}`, import.meta.url)), mime }]));
const server = createServer(async (req, res) => {
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  try {
    const url = new URL(req.url, origin);
    if (loopback && req.headers.host !== new URL(origin).host) fail('Endereço inválido.', 421);
    if (url.pathname.startsWith('/api/')) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(await api(req, res, url)));
      return;
    }
    const asset = assets.get(url.pathname);
    if (!asset || req.method !== 'GET') fail('Página não encontrada.', 404);
    res.setHeader('Content-Type', asset.mime.startsWith('text/') ? `${asset.mime}; charset=utf-8` : asset.mime);
    res.end(asset.data);
  } catch (error) {
    res.statusCode = error.status || 500;
    if (!error.status) console.error(error.name, error.code || 'internal');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: error.status ? error.message : 'Não foi possível concluir a operação.' }));
  }
});
server.listen(port, demo || loopback ? '127.0.0.1' : process.env.BIND_HOST || '127.0.0.1', () => console.log(`Em Comum disponível em ${origin}${demo ? ' (demonstração local com dados fictícios)' : ''}`));
