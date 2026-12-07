import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { today } from '../finance.mjs';

function otp(secret, offset = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map(char => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const result = createHmac('sha1', key).update(counter).digest();
  return String((result.readUInt32BE(result.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

test('restringe a API, ativa duas contas com MFA, compartilha o orçamento e revoga acesso', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'em-comum-test-'));
  let child;
  try {
    const reservation = createServer().listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const port = reservation.address().port;
    await new Promise(done => reservation.close(done));
    const origin = `http://127.0.0.1:${port}`;
    const env = { ...process.env, PORT: String(port), APP_ORIGIN: origin, DATA_DIR: directory };
    const command = args => execFileSync(process.execPath, ['server.mjs', ...args], { env, encoding: 'utf8' });
    const adminInvitation = command(['invite-admin', 'admin@example.test', 'Admin']).trim().split(' ').at(-1);
    child = spawn(process.execPath, ['server.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('Servidor encerrou prematuramente'); })]);
    async function call(path, { method = 'GET', input, cookie, requestOrigin = origin } = {}) {
      const response = await fetch(`${origin}/api/${path}`, { method, headers: { ...(input ? { 'Content-Type': 'application/json', Origin: requestOrigin } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: input ? JSON.stringify(input) : undefined });
      const setCookie = response.headers.get('set-cookie');
      return { status: response.status, data: await response.json(), cookie: setCookie?.split(';')[0], setCookie };
    }
    async function post(path, input, cookie) { return call(path, { method: 'POST', input, cookie }); }
    async function createAccount(invitation, remember = false) {
      const started = await post('activate/start', { invitation });
      assert.equal(started.status, 200);
      assert.match(started.data.qr, /^data:image\/png;base64,iVBORw0KGgo/);
      const password = 'Uma senha longa de teste 42';
      assert.equal((await post('activate/finish', { invitation, password, otp: '99999' })).status, 400);
      const code = otp(started.data.secret);
      const finished = await post('activate/finish', { invitation, password, otp: code, remember });
      assert.equal(finished.status, 200);
      assert.ok(finished.cookie);
      assert.match(finished.setCookie, remember ? /Max-Age=604800/ : /Max-Age=43200/);
      assert.equal((await post('activate/start', { invitation })).status, 401);
      assert.equal((await post('login', { email: started.data.email, password, otp: code })).status, 401);
      if (!remember) {
        const trusted = await post('login', { email: started.data.email, password, otp: otp(started.data.secret, 1), remember: true });
        assert.equal(trusted.status, 200);
        assert.match(trusted.setCookie, /HttpOnly; SameSite=Strict; Max-Age=604800/);
        assert.equal((await call('data', { cookie: trusted.cookie })).status, 200);
        await post('logout', {}, trusted.cookie);
        assert.equal((await call('data', { cookie: trusted.cookie })).status, 401);
      }
      return finished.cookie;
    }
    assert.equal((await call('data')).status, 401);
    assert.equal((await call('login', { method: 'POST', input: {}, requestOrigin: 'https://example.test' })).status, 403);
    const admin = await createAccount(adminInvitation);
    const invited = await post('members', { email: 'member@example.test', name: 'Participante' }, admin);
    assert.equal(invited.status, 200);
    const member = await createAccount(invited.data.code, true);
    assert.equal((await call('members', { cookie: member })).status, 403);
    const payload = { requestId: 'abc12345-1234-4567-8234-abcdef123456', type: 'income', amount: 199_999, date: today(), description: 'Aporte deste mês', method: 'Pix', category: 'Aporte ao orçamento' };
    const entry = await post('entries', payload, member);
    assert.equal(entry.status, 200);
    assert.deepEqual((await post('entries', payload, member)).data, entry.data);
    const changed = await call('entries', { method: 'PUT', input: { ...entry.data, amount: 200_000 }, cookie: admin });
    assert.equal(changed.status, 200);
    assert.equal((await call('entries', { method: 'PUT', input: entry.data, cookie: member })).status, 409);
    const snapshot = await call('data', { cookie: admin });
    assert.equal(snapshot.data.income, 200_000);
    assert.equal(snapshot.data.entries.length, 1);
    assert.equal(snapshot.data.entries[0].actor, 'Participante');
    const month = today().slice(0, 7);
    const wealthPath = `patrimonio?month=${month}`;
    assert.equal((await call(wealthPath)).status, 401);
    assert.equal((await call(wealthPath, { cookie: member })).data.points.at(-1).net, null);
    const wealth = { month, version: 0, items: [{ name: 'Reserva', type: 'reserve', amount: 32_000, statement: 31_500 }, { name: 'Dívida', type: 'debt', amount: 8_000 }], statement: 200_000, checkedDate: today() };
    assert.equal((await call('patrimonio', { method: 'PUT', input: wealth, cookie: member })).status, 200);
    const report = (await call(wealthPath, { cookie: admin })).data;
    assert.equal(report.points.at(-1).net, 224_000);
    assert.equal(report.checkedBalance, 200_000);
    assert.equal(report.snapshot.items[0].statement, 31_500);
    assert.equal((await call('patrimonio', { method: 'PUT', input: wealth, cookie: admin })).status, 409);
    assert.equal((await call('investimentos')).status, 401);
    const purchase = { symbol: 'BBSE3', type: 'Ação', kind: 'buy', date: today() };
    assert.equal((await post('investimentos', { ...purchase, id: 'a9876543-1234-4567-8234-abcdef123456', quantity: 10, amount: 20_000 }, member)).status, 200);
    assert.equal((await post('investimentos', { ...purchase, id: 'b9876543-1234-4567-8234-abcdef123456', quantity: 20, amount: 50_000 }, admin)).status, 200);
    assert.equal((await post('investimentos', { ...purchase, id: 'c9876543-1234-4567-8234-abcdef123456', kind: 'sell', quantity: 31, amount: 80_000 }, admin)).status, 400);
    assert.equal((await post('investimentos', { ...purchase, id: 'd9876543-1234-4567-8234-abcdef123456', kind: 'sell', quantity: 10, amount: 30_000 }, admin)).status, 200);
    assert.equal((await post('investimentos', { ...purchase, id: 'e9876543-1234-4567-8234-abcdef123456', kind: 'income', payout: 'Dividendo', amount: 1_500 }, member)).status, 200);
    assert.equal((await call('investimentos/cotacao-manual', { method: 'PUT', input: { symbol:'BBSE3', date: today(), amount: 2700 }, cookie: admin })).status, 200);
    const portfolio = (await call('investimentos', { cookie: member })).data;
    assert.equal(portfolio.positions[0].quantity, 20);
    assert.equal(portfolio.positions[0].cost, 46_667);
    assert.equal(portfolio.positions[0].quote.cents, 2700);
    assert.equal(portfolio.income[0].amount, 1500);
    const [account] = (await call('members', { cookie: admin })).data;
    assert.equal((await call('members', { method: 'DELETE', input: { id: account.id }, cookie: admin })).status, 200);
    assert.equal((await call('data', { cookie: member })).status, 401);
    const backup = join(directory, 'backup.sqlite');
    command(['backup', backup]);
    const copy = new DatabaseSync(backup, { readOnly: true });
    try {
      assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(copy.prepare('SELECT COUNT(*) AS count FROM entries').get().count, 1);
    } finally { copy.close(); }
  } finally {
    if (child && child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
