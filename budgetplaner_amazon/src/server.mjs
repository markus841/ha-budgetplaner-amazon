// Bedienseite und Zeitplan des Add-ons. Erreichbar nur ueber Home Assistant (Ingress), wenn INGRESS_ONLY=1.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import * as app from './app.mjs';

const PORT = Number(process.env.PORT ?? 8099);
const UI = readFileSync(new URL('./ui.html', import.meta.url));
const INGRESS = '172.30.32.2'; // feste Adresse des Home-Assistant-Ingress
const json = (res, o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };

export const server = http.createServer(async (req, res) => {
  if (process.env.INGRESS_ONLY === '1' && !(req.socket.remoteAddress ?? '').endsWith(INGRESS)) { res.writeHead(403); return res.end('Nur ueber Home Assistant erreichbar'); }
  const path = new URL(req.url, 'http://x').pathname.replace(/\/+$/, '') || '/';
  try {
    if (req.method === 'GET' && path === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(UI); }
    if (req.method === 'GET' && path === '/api/status') return json(res, app.status());
    if (req.method === 'POST' && path.startsWith('/api/')) {
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 1e5) throw new Error('zu gross'); }
      const b = raw ? JSON.parse(raw) : {};
      if (path === '/api/connect') return json(res, await app.connect(b.email, b.password));
      if (path === '/api/answer') return json(res, await app.answer(String(b.text ?? '')));
      if (path === '/api/run') return json(res, await app.run(false));
      if (path === '/api/reset') return json(res, await app.reset());
    }
    res.writeHead(404); res.end('nicht gefunden');
  } catch (e) { json(res, { ...app.status(), message: e.message }, 500); }
});

if (process.env.NO_LISTEN !== '1') {
  server.listen(PORT, '0.0.0.0', () => console.log(`[amazon] Bedienseite auf Port ${PORT}`));
  // jede Minute: aufgehobene Lieferung nachholen, faelligen Abruf starten
  setInterval(async () => { try { await app.flush(); if (app.due()) { console.log('[amazon] taeglicher Abruf'); await app.run(true); } } catch (e) { console.error('[amazon]', e.message); } }, 60e3);
}
