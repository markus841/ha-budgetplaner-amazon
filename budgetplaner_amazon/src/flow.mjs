// Amazon-Anmeldung und Lesen der Bestellseiten mit einem echten Browser (Playwright).
// Zustandslos, was Geheimnisse angeht: Zugangsdaten und Sitzung (Cookies) kommen je Aufruf von der App und gehen an sie zurueck.
// Sperrschutz: je Lauf hoechstens EIN Passwortversuch; alles, was Amazon darueber hinaus fragt, geht an den Nutzer.
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
const { chromium } = createRequire(import.meta.url)('playwright');
import { compactInPage } from './compact.mjs';

const BASE = (process.env.AMAZON_BASE ?? 'https://www.amazon.de').replace(/\/$/, '');
const ORDERS = '/your-orders/orders?timeFilter=months-3';
const TRANSACTIONS = '/cpe/yourpayments/transactions';
const DETAILS = (id) => `/your-orders/order-details?orderID=${id}`;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SESSION_TTL = 10 * 60e3;
const PAUSE = BASE.includes('127.0.0.1') ? 0 : 1500; // gegen das echte Amazon nicht hetzen

const SEL = {
  email: '#ap_email, #ap_email_login, input[name="email"][type="email"], input[name="email"][type="text"]',
  password: '#ap_password',
  code: '#auth-mfa-otpcode, input[name="otpCode"], #cvf-input-code, input[name="code"], #input-box-otp',
  captcha: '#captchacharacters, #auth-captcha-guess, input[name="cvf_captcha_input"], #aa_captcha_input, input[name="field-keywords"][id="captchacharacters"]',
  error: '#auth-error-message-box, #auth-warning-message-box, .cvf-widget-alert-message',
  submit: '#auth-signin-button, #cvf-submit-otp-button, #signInSubmit, #continue, input[type="submit"], button[type="submit"]',
  remember: '#auth-mfa-remember-device, input[name="rememberDevice"], input[name="rememberMe"]'
};

let browser = null;
const sessions = new Map();
export const openSessions = () => sessions.size;

async function newContext(storageState) {
  browser ??= await chromium.launch({ args: ['--disable-blink-features=AutomationControlled'] });
  return browser.newContext({ storageState: storageState ?? undefined, userAgent: UA, locale: 'de-DE', timezoneId: 'Europe/Berlin', viewport: { width: 900, height: 760 } });
}
const vis = async (page, sel) => { const l = page.locator(sel).first(); return (await l.count()) > 0 && (await l.isVisible().catch(() => false)) ? l : null; };
const settle = async (page) => { await page.waitForLoadState('domcontentloaded').catch(() => {}); if (PAUSE) await page.waitForTimeout(PAUSE + Math.random() * 1000); };

/** Seite fuer den Versand entschlacken: nur das Geruest mit Text bleibt (Skripte, Stile, Grafiken, Bilddaten raus). */
export function slim(html) {
  return String(html)
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(link|meta)\b[^>]*>/gi, '')
    .replace(/\s(src|srcset|href|style|data-[\w-]+)="data:[^"]*"/gi, '')
    .replace(/\s(style|srcset|data-a-dynamic-image|data-a-state|onclick|onload)="[^"]*"/gi, '')
    .replace(/\s+/g, ' ')
    .slice(0, 350000);
}

/** Was zeigt Amazon gerade? */
export async function detect(page) {
  const path = new URL(page.url()).pathname;
  const errEl = await vis(page, SEL.error);
  const message = errEl ? (await errEl.innerText().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 200) : undefined;
  if (await vis(page, SEL.captcha)) return { state: 'captcha', message };
  if (await vis(page, SEL.code)) return { state: 'code', message };
  if (await vis(page, SEL.password)) return { state: 'password', message };
  if (await vis(page, SEL.email)) return { state: 'email', message };
  if (/^\/(ap|errors|cvf|ax)\//.test(path)) {
    const text = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
    if (/Benachrichtigung|genehmig|bestätige|approve|notification/i.test(text)) return { state: 'approval', message: text.slice(0, 200) };
    return { state: 'unknown', message: text.slice(0, 200) };
  }
  return { state: 'in' };
}

const submitWait = () => Number(process.env.AMAZON_SUBMIT_WAIT ?? 60000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Ergebnis von p, spaetestens nach ms der Ersatzwert. */
const within = (p, ms, fallback) => Promise.race([p, sleep(ms).then(() => fallback)]);
const pathOf = (page) => { try { return new URL(page.url()).pathname; } catch { return ''; } };

/**
 * Formular absenden. Der Klick wartet NICHT auf die Navigation (Playwright bricht sonst nach 30 s ab, obwohl der Klick durch war –
 * so ging am 31.12.2026 die Sitzung nach dem Code verloren). Stattdessen selbst bis zu AMAZON_SUBMIT_WAIT warten, bis die Seite
 * wechselt oder das Feld verschwindet. Rueckgabe false = Amazon hat (noch) nicht reagiert.
 */
async function submit(s, field) {
  const page = s.page;
  let navigated = false;
  const onNav = (f) => { if (f === page.mainFrame()) navigated = true; };
  page.on('framenavigated', onNav);
  // Was geschieht nach dem Klick im Netz? Nur Seitenaufrufe des Hauptfensters, nur Methode, Pfad und Ergebnis (keine Parameter).
  const net = [];
  const doc = (r) => r.isNavigationRequest() && r.frame() === page.mainFrame();
  const entry = (r) => net.find((n) => n.r === r);
  const onReq = (r) => { if (doc(r)) net.push({ r, text: `${r.method()} ${new URL(r.url()).pathname}`, result: 'keine Antwort' }); };
  const onRes = (res) => { const n = entry(res.request()); if (n) n.result = String(res.status()); };
  const onFail = (r) => { const n = entry(r); if (n) n.result = `abgebrochen (${String(r.failure()?.errorText ?? '?').slice(0, 40)})`; };
  page.on('request', onReq); page.on('response', onRes); page.on('requestfailed', onFail);
  try {
    const b = await vis(page, SEL.submit);
    if (b) await b.click({ noWaitAfter: true, timeout: 15000 }); else await field.press('Enter', { noWaitAfter: true, timeout: 15000 });
    const end = Date.now() + submitWait();
    let changed = false;
    while (Date.now() < end) {
      await sleep(250);
      // Abfragen an die Seite koennen haengen, solange eine Navigation unterwegs ist → nie laenger warten als die Frist
      const v = await within(field.isVisible().catch(() => false), Math.max(50, end - Date.now()), true);
      if (navigated || !v) { changed = true; break; }
    }
    if (changed) await page.waitForLoadState('domcontentloaded', { timeout: Math.max(1000, end - Date.now()) }).catch(() => {});
    if (changed) await settle(page);
    s.after = pathOf(page);
    return changed;
  } finally {
    page.off('framenavigated', onNav); page.off('request', onReq); page.off('response', onRes); page.off('requestfailed', onFail);
    s.net = net.length ? net.slice(-6).map((n) => `${n.text} → ${n.result}`).join(', ') : 'kein Seitenaufruf';
  }
}
const PENDING = { state: 'pending', message: 'Amazon hat auf die Eingabe noch nicht reagiert' };

/** Geht so weit, wie es ohne den Nutzer geht. */
async function advance(s) {
  for (let i = 0; i < 8; i++) {
    let d = await detect(s.page);
    // Zwischenseite ("Du wirst weitergeleitet"): kurz abwarten, ob Amazon von selbst weitergeht
    for (const end = Date.now() + Math.min(12000, submitWait()); d.state === 'unknown' && Date.now() < end; ) { await s.page.waitForTimeout(400); d = await detect(s.page); }
    if (d.state === 'email') {
      // abgelehnt nur mit Fehlermeldung; dieselbe Seite ohne Meldung heisst: Amazon haengt noch
      if (s.emailTried) return d.message ? { state: 'rejected', message: d.message } : PENDING;
      s.emailTried = true;
      const f = await vis(s.page, SEL.email); await f.fill(s.email);
      if (!(await submit(s, f))) return PENDING;
    } else if (d.state === 'password') {
      if (s.pwTried) return d.message ? { state: 'rejected', message: d.message } : PENDING;
      s.pwTried = true;
      const f = await vis(s.page, SEL.password); await f.fill(s.password);
      const r = await vis(s.page, SEL.remember); if (r) await r.check().catch(() => {});
      if (!(await submit(s, f))) return PENDING;
    } else return d;
  }
  return { state: 'unknown', message: 'Anmeldung dreht sich im Kreis' };
}

/**
 * Liest Bestellliste (alle Seiten der letzten 3 Monate), Zahlungen und die Detailseiten der Bestellungen, die noch nicht gelesen
 * wurden (s.known) – je Lauf hoechstens AMAZON_DETAILS, der Rest folgt im naechsten Lauf (more). Geliefert wird nur der Inhalt
 * (compactInPage), nicht die ganze Seite.
 */
async function collect(s) {
  const pages = [];
  const grab = async (kind, path) => {
    await s.page.goto(BASE + path, { waitUntil: 'domcontentloaded', timeout: 45000 }); await settle(s.page);
    if ((await detect(s.page)).state !== 'in') return null;
    const html = await within(s.page.evaluate(compactInPage).catch(() => null), 15000, null) ?? slim(await s.page.content());
    const p = { kind, url: s.page.url().slice(0, 500), html }; pages.push(p);
    return p;
  };
  // Bestellnummern nur aus den Bestellkarten (auf der Seite stehen auch fremde Nummern, z. B. Rueckruf-Hinweise)
  const idsOn = () => s.page.evaluate(() => [...document.querySelectorAll('.order-card .yohtmlc-order-id')].map((e) => (e.textContent.match(/\d{3}-\d{7}-\d{7}/) ?? [])[0]).filter(Boolean)).catch(() => []);
  if (!(await grab('orders', ORDERS))) return null;
  const ids = new Set(await idsOn());
  const last = await s.page.evaluate(() => Math.max(1, ...[...document.querySelectorAll('.a-pagination li')].map((li) => Number(li.textContent.trim())).filter((n) => n > 0 && n < 500))).catch(() => 1);
  for (let i = 1; i < Math.min(last, Number(process.env.AMAZON_ORDER_PAGES ?? 20)); i++) {
    if (!(await grab('orders', `${ORDERS}&page=${i}`))) break;
    for (const id of await idsOn()) ids.add(id);
  }
  await grab('transactions', TRANSACTIONS);
  const known = new Set(s.known ?? []), todo = [...ids].filter((id) => !known.has(id)), max = Number(process.env.AMAZON_DETAILS ?? 40);
  const detailIds = [];
  for (const id of todo.slice(0, max)) {
    const p = await grab('details', DETAILS(id)).catch(() => null);
    // nur als gelesen merken, wenn Amazon die Bestellung wirklich gezeigt hat (sonst beim naechsten Lauf noch einmal)
    if (p && p.html.includes('data-component="orderId"')) detailIds.push(id);
  }
  return { pages, orderIds: ids.size, detailIds, more: todo.length - detailIds.length };
}

async function finish(s, d, keep) {
  if (d.state === 'in') {
    const got = await collect(s);
    if (got) {
      const storageState = await s.context.storageState();
      await close(s);
      return { state: 'in', after: s.after, net: s.net, ...got, storageState };
    }
    d = await advance(s); // Amazon wollte fuer die Bestellungen doch noch etwas
    if (d.state === 'in') d = { state: 'unknown', message: 'Bestellseite nicht erreichbar' };
  }
  const shot = (await within(s.page.screenshot({ type: 'jpeg', quality: 55 }).catch(() => null), 8000, null))?.toString('base64');
  const out = { state: d.state, message: d.message, shot, url: s.page.url().split('?')[0], after: s.after ?? pathOf(s.page), net: s.net };
  const interactive = ['code', 'captcha', 'approval', 'unknown', 'pending'].includes(d.state);
  if (keep && interactive) { sessions.set(s.id, s); touch(s); return { ...out, session: s.id }; }
  if (d.state === 'unknown') out.html = await s.page.content().catch(() => undefined);
  await close(s);
  return out;
}
function touch(s) { clearTimeout(s.timer); s.timer = setTimeout(() => close(s), SESSION_TTL); s.timer.unref?.(); }
async function close(s) { clearTimeout(s.timer); sessions.delete(s.id); await s.context.close().catch(() => {}); }

async function open({ email, password, storageState, known }) {
  const context = await newContext(storageState);
  const s = { id: randomUUID(), context, page: await context.newPage(), email, password, known };
  await s.page.goto(BASE + ORDERS, { waitUntil: 'domcontentloaded', timeout: 45000 }); await settle(s.page);
  return s;
}

/** Anmeldung durch den Nutzer angestossen: Rueckfragen bleiben als Sitzung offen. */
export async function start(cred) { const s = await open(cred); try { return await finish(s, await advance(s), true); } catch (e) { await close(s); throw e; } }

/** Antwort des Nutzers auf eine Rueckfrage (Code, Bilderraetsel). Leerer Text = nur neu nachsehen (Bestaetigung per Link/App). */
export async function input(id, text) {
  const s = sessions.get(id);
  if (!s) throw new Error('Sitzung abgelaufen – bitte neu verbinden');
  touch(s);
  // Fehler beenden die Sitzung NICHT: hat Amazon die Eingabe schon angenommen, haengen daran die Cookies. Der Nutzer kann nachsehen.
  try {
    const find = async () => (await vis(s.page, SEL.code)) ?? (await vis(s.page, SEL.captcha)) ?? (await vis(s.page, 'input[type="text"], input[type="tel"], input[type="number"]'));
    const f = text ? await within(find(), 8000, null) : null;
    if (f) {
      await f.fill(String(text).trim());
      const r = await vis(s.page, SEL.remember); if (r) await r.check().catch(() => {});
      if (!(await submit(s, f))) return await finish(s, PENDING, true);
    }
    // Kein Feld (mehr) oder nur "Nachsehen": schauen, wo Amazon inzwischen steht. Haengt die Seite weiter, nach einer Frist aufgeben
    // (Abfragen blockieren waehrend einer laufenden Navigation) – die Sitzung bleibt offen.
    const d = await within(advance(s), Math.min(20000, submitWait() * 4) + 1000, PENDING);
    return await finish(s, d, true);
  } catch (e) {
    if (s.page.isClosed()) { await close(s); throw e; }
    return await finish(s, { state: 'pending', message: `Fehler beim Bedienen der Amazon-Seite: ${String(e.message).split('\n')[0].slice(0, 160)}` }, true);
  }
}
export async function cancel(id) { const s = sessions.get(id); if (s) await close(s); }

/** Automatischer Abruf: nutzt die gespeicherte Sitzung; fragt Amazon mehr als das Passwort, wird nur der Zustand gemeldet. */
export async function fetchOrders(cred) { const s = await open(cred); try { return await finish(s, await advance(s), false); } catch (e) { await close(s); throw e; } }

export async function shutdown() { for (const s of [...sessions.values()]) await close(s); await browser?.close().catch(() => {}); browser = null; }
