import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMock } from './mock-amazon.mjs';

let mock, srv, base, dir, flow;
before(async () => {
  mock = await startMock(); dir = mkdtempSync(join(tmpdir(), 'amz-'));
  Object.assign(process.env, { AMAZON_BASE: mock.base, DATA_DIR: dir, NO_LISTEN: '1', BUDGET_URL: 'http://127.0.0.1:9', BUDGET_TOKEN: 'x' });
  flow = await import('../src/flow.mjs'); srv = (await import('../src/server.mjs')).server;
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { await flow.shutdown(); srv.close(); mock.close(); rmSync(dir, { recursive: true, force: true }); });
const post = async (p, b) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).json();

test('Bedienseite wird ausgeliefert, nur relative Adressen (Home-Assistant-Ingress)', async () => {
  const h = await (await fetch(base + '/')).text();
  assert.match(h, /Amazon-Bestellungen/); assert.doesNotMatch(h, /fetch\('\//); assert.doesNotMatch(h, /(src|href)="\//);
});
test('Verbinden mit Rueckfrage und Antwort ueber die Schnittstelle; Passwort kommt nie zurueck', async () => {
  const a = await post('/api/connect', { email: 'otp@test.de', password: 'geheim' });
  assert.equal(a.status, 'ask'); assert.ok(a.ask.shot);
  const b = await post('/api/answer', { text: '123456' });
  assert.equal(b.status, 'ok'); assert.equal(b.pendingPush, true); // Budget-Tool im Test nicht erreichbar
  const st = await (await fetch(base + '/api/status')).json();
  assert.equal(st.email, 'o…@test.de'); assert.doesNotMatch(JSON.stringify(st), /geheim|cookies/);
});
test('Nur ueber den Ingress erreichbar, wenn so eingestellt', async () => {
  process.env.INGRESS_ONLY = '1';
  try { assert.equal((await fetch(base + '/api/status')).status, 403); } finally { delete process.env.INGRESS_ONLY; }
});
