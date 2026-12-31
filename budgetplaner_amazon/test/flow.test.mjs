// NODE_PATH=<playwright-node_modules> node --test amazon/test/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMock } from './mock-amazon.mjs';

let mock, flow;
before(async () => { mock = await startMock(); process.env.AMAZON_BASE = mock.base; flow = await import('../src/flow.mjs'); });
after(async () => { await flow.shutdown(); mock.close(); });

test('Anmeldung ohne Rueckfrage: angemeldet, Seiten gelesen, Sitzung zum Speichern', async () => {
  const r = await flow.start({ email: 'plain@test.de', password: 'geheim' });
  assert.equal(r.state, 'in');
  assert.deepEqual(r.pages.map((p) => p.kind), ['orders', 'transactions', 'details', 'details']);
  assert.match(r.pages[0].html, /304-1111111-1111111/);
  assert.ok(r.storageState.cookies.some((c) => c.name === 'sess'));
  assert.equal(r.session, undefined);
});

test('falsches Passwort: abgelehnt nach genau einem Versuch', async () => {
  const before = mock.stats.pwAttempts;
  const r = await flow.start({ email: 'plain@test.de', password: 'falsch' });
  assert.equal(r.state, 'rejected'); assert.match(r.message, /Passwort/);
  assert.equal(mock.stats.pwAttempts - before, 1);
});

test('unbekannte E-Mail: abgelehnt, kein Passwortversuch', async () => {
  const before = mock.stats.pwAttempts;
  const r = await flow.start({ email: 'niemand@test.de', password: 'geheim' });
  assert.equal(r.state, 'rejected'); assert.equal(mock.stats.pwAttempts, before);
});

test('Zwei-Schritt-Code: Rueckfrage mit Bild, nach Eingabe angemeldet', async () => {
  const r = await flow.start({ email: 'otp@test.de', password: 'geheim' });
  assert.equal(r.state, 'code'); assert.ok(r.session); assert.ok(r.shot.length > 500);
  const wrong = await flow.input(r.session, '000000');
  assert.equal(wrong.state, 'code'); assert.equal(wrong.session, r.session);
  const ok = await flow.input(r.session, '123456');
  assert.equal(ok.state, 'in'); assert.equal(ok.pages.length, 4);
  await assert.rejects(() => flow.input(r.session, '1'), /Sitzung/);
});

test('Bilderraetsel wird als solches gemeldet', async () => {
  const r = await flow.start({ email: 'cap@test.de', password: 'geheim' });
  assert.equal(r.state, 'captcha'); assert.ok(r.session);
  await flow.cancel(r.session);
});

test('Abruf mit gespeicherter Sitzung: kein Passwortversuch', async () => {
  const first = await flow.start({ email: 'plain@test.de', password: 'geheim' });
  const before = mock.stats.pwAttempts;
  const r = await flow.fetchOrders({ email: 'plain@test.de', password: 'geheim', storageState: first.storageState });
  assert.equal(r.state, 'in'); assert.equal(mock.stats.pwAttempts, before);
});

test('Abruf ohne gueltige Sitzung und mit Rueckfrage: meldet den Zustand, haelt keine Sitzung offen', async () => {
  const r = await flow.fetchOrders({ email: 'otp@test.de', password: 'geheim', storageState: { cookies: [], origins: [] } });
  assert.equal(r.state, 'code'); assert.equal(r.session, undefined);
  assert.equal(flow.openSessions(), 0);
});

test('Seiten werden vor dem Versand entschlackt: keine Skripte, Stile, Bilddaten; begrenzte Groesse', () => {
  const html = '<html><head><style>a{}</style><script>var x = "304-0000000-0000000"</script></head><body><!-- k --><svg><path d="M0"/></svg>'
    + '<img src="data:image/png;base64,AAAA"><div class="order">Bestellnr. 304-1111111-1111111   <b>LEGO</b></div><noscript>n</noscript></body></html>';
  const out = flow.slim(html);
  assert.match(out, /<div class="order">Bestellnr\. 304-1111111-1111111 <b>LEGO<\/b><\/div>/);
  assert.doesNotMatch(out, /script|style|svg|base64|noscript|<!--/);
  assert.ok(flow.slim('<p>x</p>'.repeat(200000)).length <= 350000);
});
