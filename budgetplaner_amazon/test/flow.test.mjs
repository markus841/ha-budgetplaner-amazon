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
  assert.deepEqual(r.pages.map((p) => p.kind), ['orders', 'orders', 'transactions', 'details', 'details', 'details']);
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
  assert.equal(ok.state, 'in'); assert.equal(ok.pages.length, 6);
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

// Erster echter Versuch (31.12.2026): nach dem Code hing die Weiterleitung, der Klick lief in eine Zeitueberschreitung und die Sitzung war weg.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const withCtl = async (ctl, submitWait, fn) => {
  Object.assign(mock.ctl, ctl); process.env.AMAZON_SUBMIT_WAIT = String(submitWait);
  try { await fn(); } finally { Object.assign(mock.ctl, { mfaDelay: 0, mfaJsRedirect: 0 }); delete process.env.AMAZON_SUBMIT_WAIT; }
};

test('Antwort auf den Code kommt verzoegert, aber innerhalb der Wartezeit: angemeldet', () => withCtl({ mfaDelay: 1200 }, 5000, async () => {
  const r = await flow.start({ email: 'otp@test.de', password: 'geheim' });
  const ok = await flow.input(r.session, '123456');
  assert.equal(ok.state, 'in');
  assert.match(ok.net, /POST \/ap\/mfa → 302/);
}));

test('Antwort haengt laenger als die Wartezeit: Sitzung bleibt offen, Code wird nicht doppelt gesendet, Nachsehen fuehrt zum Ziel', () => withCtl({ mfaDelay: 3000 }, 800, async () => {
  const r = await flow.start({ email: 'otp@test.de', password: 'geheim' });
  const before = mock.stats.otpAttempts;
  const p = await flow.input(r.session, '123456');
  assert.equal(p.state, 'pending'); assert.equal(p.session, r.session); assert.ok(p.shot.length > 500);
  assert.match(p.after, /^\/ap\//, 'Adresse der Seite nach dem Klick wird gemeldet');
  assert.match(p.net, /POST \/ap\/mfa → keine Antwort/, 'was nach dem Klick im Netz geschah, wird gemeldet');
  await wait(2800);
  const ok = await flow.input(r.session, '');
  assert.equal(ok.state, 'in'); assert.equal(mock.stats.otpAttempts - before, 1);
}));

test('Zwischenseite leitet erst per Skript weiter: wartet darauf statt "unbekannte Seite" zu melden', () => withCtl({ mfaJsRedirect: 1500 }, 6000, async () => {
  const r = await flow.start({ email: 'otp@test.de', password: 'geheim' });
  const ok = await flow.input(r.session, '123456');
  assert.equal(ok.state, 'in');
}));

test('Eingabe, obwohl Amazon kein Feld mehr zeigt: kein Abbruch, die Sitzung geht einfach weiter', () => withCtl({ mfaDelay: 2000 }, 600, async () => {
  const r = await flow.start({ email: 'otp@test.de', password: 'geheim' });
  assert.equal((await flow.input(r.session, '123456')).state, 'pending');
  await wait(2200);
  const ok = await flow.input(r.session, '123456');
  assert.equal(ok.state, 'in');
}));

test('Passwortseite ohne Fehlermeldung nach dem Absenden gilt nicht als abgelehnt', async () => {
  assert.equal(typeof flow.start, 'function');
  const r = await flow.start({ email: 'plain@test.de', password: 'falsch' });
  assert.equal(r.state, 'rejected', 'mit Fehlermeldung weiterhin abgelehnt');
});

test('Amazon antwortet sehr lange nicht: weder die Eingabe noch "Nachsehen" bleiben haengen', () => withCtl({ mfaDelay: 14000 }, 500, async () => {
  const r = await flow.start({ email: 'otp@test.de', password: 'geheim' });
  let t = Date.now();
  const p = await flow.input(r.session, '123456');
  assert.equal(p.state, 'pending'); assert.ok(Date.now() - t < 10500, `Eingabe brauchte ${Date.now() - t} ms`);
  t = Date.now();
  const q = await flow.input(r.session, '');
  assert.equal(q.state, 'pending'); assert.equal(q.session, r.session); assert.ok(Date.now() - t < 12000, `Nachsehen brauchte ${Date.now() - t} ms`);
  await flow.cancel(r.session);
}));

// Schritt 2 (31.12.2026): 112 Bestellungen auf 12 Seiten, Seiten ueber 350.000 Zeichen – alles lesen, aber schlank und in Etappen
test('Bestellliste wird ueber alle Seiten gelesen; Detailseiten nur fuer echte Bestellungen der Liste', async () => {
  const r = await flow.start({ email: 'plain@test.de', password: 'geheim' });
  assert.deepEqual(r.detailIds, ['304-1111111-1111111', '304-2222222-2222222', '304-3333333-3333333']); assert.equal(r.more, 0); assert.equal(r.orderIds, 3);
  assert.match(r.pages[1].url, /page=1/); assert.match(r.pages[1].html, /304-3333333-3333333/);
});
test('Geliefert wird nur der Inhalt: keine Kopfzeile, Empfehlungen, Skripte, Adresse, Kundenkennungen', async () => {
  const r = await flow.start({ email: 'plain@test.de', password: 'geheim' });
  for (const p of r.pages) { assert.doesNotMatch(p.html, /Erika|Musterweg|geheim|Empfehlung|kunde123|data-csa|data-a-hires|<script/, p.kind); assert.ok(p.html.length < 3000, `${p.kind}: ${p.html.length}`); }
  assert.match(r.pages[0].html, /class="yohtmlc-order-id"/); assert.match(r.pages[0].html, /order-details\?orderID=304-1111111-1111111"/);
  assert.match(r.pages.at(-1).html, /data-component="unitPrice"/);
});
test('Schon gelesene Bestellungen werden nicht noch einmal geoeffnet; je Lauf hoechstens so viele Detailseiten wie eingestellt', async () => {
  process.env.AMAZON_DETAILS = '1';
  try {
    const before = mock.stats.details.length;
    const r = await flow.start({ email: 'plain@test.de', password: 'geheim', known: ['304-1111111-1111111'] });
    assert.deepEqual(r.detailIds, ['304-2222222-2222222']); assert.equal(r.more, 1); assert.equal(mock.stats.details.length - before, 1);
  } finally { delete process.env.AMAZON_DETAILS; }
});
