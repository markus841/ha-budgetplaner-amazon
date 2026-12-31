import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { startMock } from './mock-amazon.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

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
const settled = async () => { for (let i = 0; i < 200; i++) { const s = await (await fetch(base + '/api/status')).json(); if (!s.busy) return s; await new Promise((r) => setTimeout(r, 100)); } throw new Error('bleibt beschaeftigt'); };

test('Verbinden mit Rueckfrage und Antwort ueber die Schnittstelle; Passwort kommt nie zurueck', async () => {
  await post('/api/connect', { email: 'otp@test.de', password: 'geheim' });
  const a = await settled();
  assert.equal(a.status, 'ask'); assert.ok(a.ask.shot);
  await post('/api/answer', { text: '123456' });
  const b = await settled();
  assert.equal(b.status, 'ok'); assert.equal(b.pendingPush, true); // Budget-Tool im Test nicht erreichbar
  assert.equal(b.email, 'o…@test.de'); assert.doesNotMatch(JSON.stringify(b), /geheim|cookies/);
  await post('/api/reset', {});
});
// 31.12.2026, Add-on 0.1.1: nach "Senden" blieb die Bedienseite auf "Sende …" stehen – die Anfrage wartete auf Amazon, und die Seite
// sah danach nie wieder nach.
test('Lange Schritte blockieren die Anfrage nicht: Antwort kommt sofort mit "beschaeftigt" und sagt, was gerade laeuft', async () => {
  mock.ctl.mfaDelay = 1500;
  try {
    await post('/api/connect', { email: 'otp@test.de', password: 'geheim' }); await settled();
    const t0 = Date.now();
    const r = await post('/api/answer', { text: '123456' });
    assert.ok(Date.now() - t0 < 500, 'Antwort ohne Warten'); assert.equal(r.busy, true); assert.match(r.doing.text, /Amazon/); assert.ok(r.doing.since);
    assert.equal((await settled()).status, 'ok');
  } finally { mock.ctl.mfaDelay = 0; await post('/api/reset', {}); }
});
test('Bedienseite sieht von selbst nach, bis der Schritt fertig ist – auch nach neu Laden mitten im Schritt', async () => {
  mock.ctl.mfaDelay = 2500;
  const b = await chromium.launch(); const page = await b.newPage();
  try {
    await page.goto(base + '/');
    await page.fill('#em', 'otp@test.de'); await page.fill('#pw', 'geheim'); await page.click('button[data-a="connect"]');
    await page.fill('#ans', '123456', { timeout: 15000 }); await page.click('button[data-a="answer"]');
    await page.waitForSelector('.doing'); assert.match(await page.innerText('.doing'), /Amazon/);
    await page.reload();
    await page.waitForSelector('.doing', { timeout: 2000 });
    await page.waitForSelector('.pill:text("verbunden")', { timeout: 15000 });
    assert.equal(await page.locator('.doing').count(), 0);
  } finally { mock.ctl.mfaDelay = 0; await b.close(); await post('/api/reset', {}); }
});
test('Offene Bedienseite zeigt auch, was im Hintergrund geschah (taeglicher Abruf), ohne neu Laden – und stoert dabei keine Eingabe', async () => {
  const b = await chromium.launch(); const page = await b.newPage();
  try {
    await page.addInitScript(() => { window.IDLE_POLL = 300; });
    await page.goto(base + '/');
    await page.fill('#em', 'halb getippt'); await page.focus('#em');
    const app = await import('../src/app.mjs');
    await app.connect('plain@test.de', 'geheim'); // wie ein Lauf im Hintergrund, nicht von dieser Seite angestossen
    await new Promise((r) => setTimeout(r, 900));
    assert.equal(await page.inputValue('#em'), 'halb getippt', 'waehrend der Eingabe wird nicht neu gezeichnet');
    await page.evaluate(() => { document.getElementById('em').value = ''; document.activeElement.blur(); });
    await page.waitForSelector('.pill:text("verbunden")', { timeout: 3000 });
  } finally { await b.close(); await post('/api/reset', {}); }
});
test('Nur ueber den Ingress erreichbar, wenn so eingestellt', async () => {
  process.env.INGRESS_ONLY = '1';
  try { assert.equal((await fetch(base + '/api/status')).status, 403); } finally { delete process.env.INGRESS_ONLY; }
});
