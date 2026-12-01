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

function otp(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map(char => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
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
      return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    async function post(path, input, cookie) { return call(path, { method: 'POST', input, cookie }); }
    async function createAccount(invitation) {
      const started = await post('activate/start', { invitation });
      assert.equal(started.status, 200);
      assert.match(started.data.qr, /^data:image\/png;base64,iVBORw0KGgo/);
      const password = 'Uma senha longa de teste 42';
      const code = otp(started.data.secret);
      assert.equal((await post('activate/finish', { invitation, password, otp: '99999' })).status, 400);
      const finished = await post('activate/finish', { invitation, password, otp: code });
      assert.equal(finished.status, 200);
      assert.ok(finished.cookie);
      assert.equal((await post('activate/start', { invitation })).status, 401);
      assert.equal((await post('login', { email: started.data.email, password, otp: code })).status, 401);
      return finished.cookie;
    }
    assert.equal((await call('data')).status, 401);
    assert.equal((await call('login', { method: 'POST', input: {}, requestOrigin: 'https://example.test' })).status, 403);
    const admin = await createAccount(adminInvitation);
    const invited = await post('members', { email: 'member@example.test', name: 'Participante' }, admin);
    assert.equal(invited.status, 200);
    const member = await createAccount(invited.data.code);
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
