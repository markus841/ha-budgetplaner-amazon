// NODE_PATH=<playwright-node_modules> node --test amazon/test/app.test.mjs
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMock } from './mock-amazon.mjs';

let mock, app, flow, budget, dir;
const got = []; let budgetUp = true;
before(async () => {
  mock = await startMock();
  budget = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    if (!budgetUp) { res.writeHead(503); return res.end(); }
    if (req.headers.authorization !== 'Bearer test-token') { res.writeHead(401); return res.end(); }
    got.push({ url: req.url, body: JSON.parse(b) }); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}');
  });
  await new Promise((ok) => budget.listen(0, '127.0.0.1', ok));
  dir = mkdtempSync(join(tmpdir(), 'amz-'));
  Object.assign(process.env, { AMAZON_BASE: mock.base, DATA_DIR: dir, BUDGET_URL: `http://127.0.0.1:${budget.address().port}`, BUDGET_TOKEN: 'test-token' });
  flow = await import('../src/flow.mjs'); app = await import('../src/app.mjs');
});
after(async () => { await flow.shutdown(); mock.close(); budget.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(async () => { await app.reset(); got.length = 0; budgetUp = true; });

test('Verbinden: Status ok, Seiten an das Budget-Tool geliefert, Passwort nie in der Statusausgabe', async () => {
  const s = await app.connect('plain@test.de', 'geheim');
  assert.equal(s.status, 'ok'); assert.equal(got.length, 6, 'eine Seite je Aufruf (Groessengrenze des Budget-Tools)');
  assert.equal(got[0].url, '/api/amazon/ingest'); assert.equal(got[0].body.status, 'ok');
  assert.deepEqual(got.map((g) => g.body.page.kind), ['orders', 'orders', 'transactions', 'details', 'details', 'details']);
  assert.equal(new Set(got.map((g) => g.body.at)).size, 1, 'alle Seiten eines Abrufs tragen denselben Zeitpunkt');
  assert.match(got[0].body.page.html, /304-1111111-1111111/);
  assert.doesNotMatch(JSON.stringify(s), /geheim/); assert.doesNotMatch(JSON.stringify(got), /geheim/);
  assert.equal(statSync(join(dir, 'state.json')).mode & 0o777, 0o600);
  assert.match(readFileSync(join(dir, 'state.json'), 'utf8'), /sess/);
});

test('Abgelehnt: gesperrt, automatischer Abruf versucht es nicht noch einmal', async () => {
  const s = await app.connect('plain@test.de', 'falsch');
  assert.equal(s.status, 'locked');
  const before = mock.stats.pwAttempts;
  assert.equal((await app.run(true)).status, 'locked');
  assert.equal(mock.stats.pwAttempts, before);
  assert.equal(got.at(-1).body.status, 'locked');
});

test('Rueckfrage beim Verbinden: Bild und Feld, nach dem Code ok', async () => {
  const s = await app.connect('otp@test.de', 'geheim');
  assert.equal(s.status, 'ask'); assert.equal(s.ask.state, 'code'); assert.ok(s.ask.shot.length > 500);
  assert.equal(s.busy, false, 'Antwort darf nicht mehr beschaeftigt melden, sonst bleiben die Knoepfe gesperrt');
  const t = await app.answer('123456');
  assert.equal(t.status, 'ok'); assert.equal(t.ask, null); assert.equal(got.filter((g) => g.body.page).length, 6);
});

test('Automatischer Abruf trifft auf Rueckfrage: wartet auf den Nutzer und pausiert', async () => {
  await app.connect('otp@test.de', 'geheim'); await app.answer('123456');
  app._test.dropSession();
  const s = await app.run(true);
  assert.equal(s.status, 'attention'); assert.equal(got.at(-1).body.status, 'attention');
  const before = mock.stats.pwAttempts;
  await app.run(true);
  assert.equal(mock.stats.pwAttempts, before, 'kein zweiter automatischer Versuch');
  assert.equal(app.due(new Date('2030-01-01T12:00:00')), false);
});

test('Budget-Tool nicht erreichbar: Lieferung wird aufgehoben und spaeter nachgeholt', async () => {
  budgetUp = false;
  const s = await app.connect('plain@test.de', 'geheim');
  assert.equal(s.status, 'ok'); assert.equal(s.pendingPush, true); assert.equal(got.length, 0);
  budgetUp = true;
  await app.flush();
  assert.equal(got.length, 6); assert.equal(app.status().pendingPush, false);
});

test('Faellig: einmal am Tag ab der eingestellten Zeit, nur wenn verbunden', async () => {
  assert.equal(app.due(new Date('2030-01-01T12:00:00')), false, 'nicht verbunden');
  await app.connect('plain@test.de', 'geheim');
  assert.equal(app.due(new Date(Date.now() + 5000)), false, 'heute schon gelaufen');
  const tomorrow = new Date(Date.now() + 864e5);
  tomorrow.setHours(3, 0, 0, 0); assert.equal(app.due(tomorrow), false, 'vor der Zeit');
  tomorrow.setHours(12, 0, 0, 0); assert.equal(app.due(tomorrow), true);
});

test('Amazon reagiert nicht rechtzeitig: Rueckfrage bleibt offen ("Nachsehen"), Verlauf nennt die Seite nach dem Klick', async () => {
  Object.assign(mock.ctl, { mfaDelay: 2500 }); process.env.AMAZON_SUBMIT_WAIT = '600';
  try {
    await app.connect('otp@test.de', 'geheim');
    const s = await app.answer('123456');
    assert.equal(s.status, 'ask'); assert.equal(s.ask.state, 'pending'); assert.ok(s.ask.shot);
    assert.match(s.log[0].text, /\/ap\//); assert.match(s.log[0].text, /Netz: POST \/ap\/mfa → keine Antwort/);
    await new Promise((r) => setTimeout(r, 2400));
    const t = await app.answer('');
    assert.equal(t.status, 'ok');
  } finally { Object.assign(mock.ctl, { mfaDelay: 0 }); delete process.env.AMAZON_SUBMIT_WAIT; }
});

test('Detailseiten in Etappen: gelesene Bestellungen merkt sich das Add-on, der Rest folgt im naechsten Lauf ohne den Nutzer', async () => {
  process.env.AMAZON_DETAILS = '2';
  try {
    const s = await app.connect('plain@test.de', 'geheim');
    assert.equal(s.more, 1); assert.match(s.log[0].text, /noch 1 Bestellung/);
    assert.equal(app.due(new Date(Date.now() + 60e3)), false, 'nicht sofort wieder');
    assert.equal(app.due(new Date(Date.now() + 31 * 60e3)), true, 'Rest nach einer halben Stunde, auch wenn heute schon gelaufen');
    got.length = 0;
    const t = await app.run(true);
    assert.equal(t.more, 0); assert.deepEqual(got.filter((g) => g.body.page.kind === 'details').length, 1);
    assert.equal(app.due(new Date(Date.now() + 31 * 60e3)), false);
  } finally { delete process.env.AMAZON_DETAILS; }
});
