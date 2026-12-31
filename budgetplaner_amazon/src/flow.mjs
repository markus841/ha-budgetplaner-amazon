// Amazon-Anmeldung und Lesen der Bestellseiten mit einem echten Browser (Playwright).
// Zustandslos, was Geheimnisse angeht: Zugangsdaten und Sitzung (Cookies) kommen je Aufruf von der App und gehen an sie zurueck.
// Sperrschutz: je Lauf hoechstens EIN Passwortversuch; alles, was Amazon darueber hinaus fragt, geht an den Nutzer.
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
const { chromium } = createRequire(import.meta.url)('playwright');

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

async function submit(page, field) {
  const b = await vis(page, SEL.submit);
  await Promise.all([page.waitForLoadState('domcontentloaded').catch(() => {}), b ? b.click() : field.press('Enter')]);
  await settle(page);
}

/** Geht so weit, wie es ohne den Nutzer geht. */
async function advance(s) {
  for (let i = 0; i < 8; i++) {
    const d = await detect(s.page);
    if (d.state === 'email') {
      if (s.emailTried) return { state: 'rejected', message: d.message ?? 'Amazon nimmt die E-Mail-Adresse nicht an' };
      s.emailTried = true;
      const f = await vis(s.page, SEL.email); await f.fill(s.email); await submit(s.page, f);
    } else if (d.state === 'password') {
      if (s.pwTried) return { state: 'rejected', message: d.message ?? 'Amazon nimmt das Passwort nicht an' };
      s.pwTried = true;
      const f = await vis(s.page, SEL.password); await f.fill(s.password);
      const r = await vis(s.page, SEL.remember); if (r) await r.check().catch(() => {});
      await submit(s.page, f);
    } else return d;
  }
  return { state: 'unknown', message: 'Anmeldung dreht sich im Kreis' };
}

async function collect(s) {
  const pages = [];
  const grab = async (kind, path) => {
    await s.page.goto(BASE + path, { waitUntil: 'domcontentloaded', timeout: 45000 }); await settle(s.page);
    if ((await detect(s.page)).state !== 'in') return false;
    pages.push({ kind, url: s.page.url().slice(0, 500), html: slim(await s.page.content()) });
    return true;
  };
  if (!(await grab('orders', ORDERS))) return null;
  const ids = [...new Set(pages[0].html.match(/\b\d{3}-\d{7}-\d{7}\b/g) ?? [])];
  await grab('transactions', TRANSACTIONS);
  // Probelauf: nur wenige Detailseiten, um den Aufbau zu sehen
  for (const id of ids.slice(0, Number(process.env.AMAZON_DETAILS ?? 3))) await grab('details', DETAILS(id));
  return pages;
}

async function finish(s, d, keep) {
  if (d.state === 'in') {
    const pages = await collect(s);
    if (pages) {
      const storageState = await s.context.storageState();
      await close(s);
      return { state: 'in', pages, storageState, orderIds: [...new Set(pages[0].html.match(/\b\d{3}-\d{7}-\d{7}\b/g) ?? [])].length };
    }
    d = await advance(s); // Amazon wollte fuer die Bestellungen doch noch etwas
    if (d.state === 'in') d = { state: 'unknown', message: 'Bestellseite nicht erreichbar' };
  }
  const shot = (await s.page.screenshot({ type: 'jpeg', quality: 55 }).catch(() => null))?.toString('base64');
  const out = { state: d.state, message: d.message, shot, url: s.page.url().split('?')[0] };
  const interactive = ['code', 'captcha', 'approval', 'unknown'].includes(d.state);
  if (keep && interactive) { sessions.set(s.id, s); touch(s); return { ...out, session: s.id }; }
  if (d.state === 'unknown') out.html = await s.page.content().catch(() => undefined);
  await close(s);
  return out;
}
function touch(s) { clearTimeout(s.timer); s.timer = setTimeout(() => close(s), SESSION_TTL); s.timer.unref?.(); }
async function close(s) { clearTimeout(s.timer); sessions.delete(s.id); await s.context.close().catch(() => {}); }

async function open({ email, password, storageState }) {
  const context = await newContext(storageState);
  const s = { id: randomUUID(), context, page: await context.newPage(), email, password };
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
  try {
    if (text) {
      const f = (await vis(s.page, SEL.code)) ?? (await vis(s.page, SEL.captcha)) ?? (await vis(s.page, 'input[type="text"], input[type="tel"], input[type="number"]'));
      if (!f) throw new Error('Amazon zeigt kein Eingabefeld');
      await f.fill(String(text).trim());
      const r = await vis(s.page, SEL.remember); if (r) await r.check().catch(() => {});
      await submit(s.page, f);
    } else await settle(s.page);
    return await finish(s, await advance(s), true);
  } catch (e) { await close(s); throw e; }
}
export async function cancel(id) { const s = sessions.get(id); if (s) await close(s); }

/** Automatischer Abruf: nutzt die gespeicherte Sitzung; fragt Amazon mehr als das Passwort, wird nur der Zustand gemeldet. */
export async function fetchOrders(cred) { const s = await open(cred); try { return await finish(s, await advance(s), false); } catch (e) { await close(s); throw e; } }

export async function shutdown() { for (const s of [...sessions.values()]) await close(s); await browser?.close().catch(() => {}); browser = null; }
