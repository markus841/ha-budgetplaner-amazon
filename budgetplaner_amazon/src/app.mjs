// Ablauf zu Hause: Zugangsdaten und Amazon-Sitzung liegen nur hier (DATA_DIR), ans Budget-Tool gehen nur die gelesenen Seiten.
// Zustaende: new (nicht verbunden) · ok · ask (Amazon fragt etwas, Nutzer sitzt davor) · attention (automatischer Abruf brauchte
// den Nutzer → pausiert) · locked (Amazon hat E-Mail/Passwort abgelehnt → kein Versuch mehr, bis neue Daten kommen).
import { existsSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as flow from './flow.mjs';

const DIR = process.env.DATA_DIR ?? '/data';
const F = { state: join(DIR, 'state.json'), pending: join(DIR, 'pending.json'), options: join(DIR, 'options.json') };
mkdirSync(DIR, { recursive: true });
const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
const opt = () => { const o = readJson(F.options, {}); return {
  url: String(o.budget_url ?? process.env.BUDGET_URL ?? '').replace(/\/$/, ''), token: String(o.token ?? process.env.BUDGET_TOKEN ?? ''),
  hour: Number(o.hour ?? process.env.RUN_HOUR ?? 9) }; };

let st = readJson(F.state, { status: 'new', log: [] });
let ask = null, busy = false, doing = null; // doing = was gerade laeuft (fuer die Bedienseite)
const save = () => writeFileSync(F.state, JSON.stringify(st), { mode: 0o600 });
const note = (text) => { st.log = [{ at: new Date().toISOString(), text }, ...(st.log ?? [])].slice(0, 30); };
const day = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

export function status() {
  const o = opt();
  return { status: st.status, email: st.email ? st.email.replace(/^(.).*(@.*)$/, '$1…$2') : null, message: st.message ?? null,
    lastRun: st.lastRun ?? null, lastOk: st.lastOk ?? null, orders: st.orders ?? null, more: st.more ?? 0, busy, doing: busy ? doing : null,
    ask: ask ? { state: ask.state, shot: ask.shot, message: ask.message ?? null } : null,
    pendingPush: existsSync(F.pending), configured: !!(o.url && o.token), log: (st.log ?? []).slice(0, 10) };
}

async function post(body) {
  const o = opt();
  if (!o.url || !o.token) throw new Error('Budget-Tool nicht eingerichtet (Adresse/Token fehlen)');
  const r = await fetch(`${o.url}/api/amazon/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${o.token}` },
    body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`Budget-Tool antwortet mit HTTP ${r.status}`);
}
/** Eine Seite je Aufruf (das Budget-Tool nimmt nur kleine Anfragen an); ohne Seiten eine reine Statusmeldung. */
async function deliver(d) {
  const { pages, ...head } = d;
  if (!pages?.length) return post(head);
  for (const page of pages) await post({ ...head, page });
}
async function push(d) {
  try { await deliver(d); if (d.pages) rmSync(F.pending, { force: true }); }
  catch (e) {
    note(`Lieferung ans Budget-Tool fehlgeschlagen: ${e.message}`);
    // gelesene Seiten aufheben; eine reine Statusmeldung ueberschreibt sie nicht
    if (d.pages || !readJson(F.pending, null)?.pages) writeFileSync(F.pending, JSON.stringify(d), { mode: 0o600 });
  }
}
/** Aufgehobene Lieferung nachholen. */
export async function flush() {
  const p = readJson(F.pending, null); if (!p) return;
  try { await deliver(p); rmSync(F.pending, { force: true }); note('Aufgehobene Lieferung nachgeholt'); save(); } catch { /* naechstes Mal */ }
}

const TEXT = { code: 'Amazon fragt nach einem Bestätigungscode', captcha: 'Amazon zeigt ein Bilderrätsel', approval: 'Amazon wartet auf deine Bestätigung (Link oder App)',
  unknown: 'Amazon zeigt eine unbekannte Seite', rejected: 'Amazon hat die Anmeldung abgelehnt',
  pending: 'Amazon hat noch nicht reagiert – gleich auf „Nachsehen“ tippen' };

async function handle(r, auto) {
  st.lastRun = new Date().toISOString();
  ask = null;
  // Adresse nach dem letzten Klick und Seitenaufrufe danach (ohne Parameter), hilft bei der Fehlersuche
  const at = (r.after ? ` · Seite: ${r.after}` : '') + (r.net ? ` · Netz: ${r.net}` : '');
  if (r.state === 'in') {
    // gelesene Detailseiten merken, damit jede Bestellung nur einmal geoeffnet wird
    Object.assign(st, { status: 'ok', storageState: r.storageState, lastOk: st.lastRun, message: null, orders: r.orderIds, more: r.more ?? 0,
      known: [...new Set([...(r.detailIds ?? []), ...(st.known ?? [])])].slice(0, 3000) });
    note(`Abruf ok · ${r.orderIds} Bestellungen, ${r.pages.length} Seiten${r.more ? ` · noch ${r.more} Bestellung${r.more === 1 ? '' : 'en'} ohne Einzelheiten, folgt automatisch` : ''}${at}`); save();
    await push({ status: 'ok', at: st.lastRun, pages: r.pages });
  } else if (r.state === 'rejected') {
    Object.assign(st, { status: 'locked', message: r.message ?? TEXT.rejected }); note(`Abgelehnt: ${st.message}${at}`); save();
    await push({ status: 'locked', at: st.lastRun, message: st.message });
  } else if (r.session) {
    ask = { session: r.session, state: r.state, shot: r.shot, message: r.message };
    Object.assign(st, { status: 'ask', message: r.state === 'pending' && r.message && !/noch nicht reagiert/.test(r.message) ? r.message : TEXT[r.state] ?? TEXT.unknown });
    note(`${st.message}${at}`); save();
  } else {
    Object.assign(st, { status: 'attention', message: `${TEXT[r.state] ?? TEXT.unknown} – bitte im Add-on neu anmelden` }); note(`${st.message}${at}`); save();
    await push({ status: 'attention', at: st.lastRun, message: st.message, pages: r.html ? [{ kind: 'unknown', url: r.url, html: flow.slim(r.html) }] : undefined });
  }
  save();
  return status();
}
const guard = async (text, fn) => {
  if (busy) return status();
  busy = true; doing = { text, since: new Date().toISOString() };
  try { await fn(); } catch (e) { note(`Fehler: ${e.message}`); st.message = e.message; save(); } finally { busy = false; }
  return status();
};

/** Neue Zugangsdaten (oder ohne Argumente: mit den gespeicherten neu anmelden). Genau ein Versuch. */
export const connect = (email, password) => guard('Melde bei Amazon an', async () => {
  if (ask) { await flow.cancel(ask.session); ask = null; }
  if (email && password) Object.assign(st, { email: String(email).trim(), password: String(password), storageState: null });
  if (!st.email || !st.password) { st.message = 'E-Mail und Passwort fehlen'; return status(); }
  save();
  return handle(await flow.start({ email: st.email, password: st.password, storageState: st.storageState ?? undefined, known: st.known }), false);
});
/** Antwort auf Amazons Rueckfrage; leer = nur nachsehen, ob die Bestaetigung durch ist. */
export const answer = (text) => guard(text ? 'Sende deine Eingabe an Amazon und warte auf die Antwort' : 'Sehe bei Amazon nach', async () => { if (!ask) return status(); return handle(await flow.input(ask.session, text), false); });
/** Abruf. auto = vom Zeitplan: nur im Zustand ok, nie mit Rueckfrage. */
export const run = (auto) => guard('Lese die Bestellungen bei Amazon', async () => {
  if (st.status !== 'ok' || !st.email) return status();
  return handle(await flow.fetchOrders({ email: st.email, password: st.password, storageState: st.storageState ?? undefined, known: st.known }), auto);
});
/** Einmal am Tag ab der eingestellten Stunde, um bis zu 40 Minuten versetzt (je Tag fest). */
export function due(now = new Date()) {
  if (st.status !== 'ok' || busy) return false;
  // Detailseiten kommen in Etappen: solange welche fehlen, alle 30 Minuten weiter
  if (st.more > 0 && st.lastRun) return now - new Date(st.lastRun) >= 30 * 60e3;
  if (st.lastRun && day(new Date(st.lastRun)) === day(now)) return false;
  const jitter = (now.getDate() * 7 + now.getMonth() * 13) % 40;
  return now.getHours() * 60 + now.getMinutes() >= opt().hour * 60 + jitter;
}
export async function reset() { if (ask) await flow.cancel(ask.session).catch(() => {}); ask = null; st = { status: 'new', log: [] }; rmSync(F.pending, { force: true }); save(); return status(); }
export const _test = { dropSession() { st.storageState = { cookies: [], origins: [] }; save(); } };
