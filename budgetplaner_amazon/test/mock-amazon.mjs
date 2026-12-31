// Nachbau der Amazon-Anmeldung fuer Tests (Feldnamen wie auf amazon.de, soweit bekannt). Nie gegen das echte Amazon testen.
import http from 'node:http';

const ACCOUNTS = { 'plain@test.de': 'plain', 'otp@test.de': 'otp', 'cap@test.de': 'captcha' };
const PW = 'geheim', OTP = '123456';
const page = (title, body) => `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
const err = (t) => `<div id="auth-error-message-box"><div class="a-alert-content">${t}</div></div>`;
const emailForm = (e = '') => page('Anmelden', `${e}<form method="post" action="/ap/signin-email"><input type="email" id="ap_email" name="email"><input id="continue" type="submit" value="Weiter"></form>`);
const pwForm = (email, e = '') => page('Anmelden', `${e}<form method="post" action="/ap/signin-pw"><input type="hidden" name="email" value="${email}"><input type="password" id="ap_password" name="password"><input type="checkbox" name="rememberMe"><input id="signInSubmit" type="submit" value="Anmelden"></form>`);
const mfaForm = (email, e = '') => page('Zwei-Schritt-Verifizierung', `${e}<form method="post" action="/ap/mfa"><input type="hidden" name="email" value="${email}"><input type="tel" id="auth-mfa-otpcode" name="otpCode"><input type="checkbox" id="auth-mfa-remember-device" name="rememberDevice"><input id="auth-signin-button" type="submit" value="Anmelden"></form>`);
const captcha = () => page('Bot Check', `<form method="get" action="/errors/validateCaptcha"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><input id="captchacharacters" name="field-keywords" type="text"><button type="submit">Weiter</button></form>`);
const orders = () => page('Meine Bestellungen', `<div class="order-card"><span>Bestellnr. 304-1111111-1111111</span><a href="/your-orders/order-details?orderID=304-1111111-1111111">Details</a></div><div class="order-card"><span>Bestellnr. 304-2222222-2222222</span></div>`);

export function startMock(port = 0) {
  const stats = { pwAttempts: 0, otpAttempts: 0 };
  // Stellschrauben fuer Tests: Antwort auf den Code verzoegern (ms) bzw. erst eine Zwischenseite zeigen, die per Skript weiterleitet
  const ctl = { mfaDelay: 0, mfaJsRedirect: 0 };
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    let body = ''; for await (const c of req) body += c;
    const f = new URLSearchParams(body);
    const inSess = /(^|;\s*)sess=ok/.test(req.headers.cookie ?? '');
    const html = (h, code = 200, hdr = {}) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', ...hdr }); res.end(h); };
    const login = () => html('', 302, { 'set-cookie': 'sess=ok; Path=/; Max-Age=86400', location: '/your-orders/orders' });
    if (u.pathname === '/ap/signin') return html(emailForm());
    if (u.pathname === '/ap/signin-email') return ACCOUNTS[f.get('email')] ? html(pwForm(f.get('email'))) : html(emailForm(err('Wir können kein Konto mit dieser E-Mail-Adresse finden')));
    if (u.pathname === '/ap/signin-pw') {
      stats.pwAttempts++;
      const mode = ACCOUNTS[f.get('email')];
      if (f.get('password') !== PW) return html(pwForm(f.get('email'), err('Dein Passwort ist nicht korrekt')));
      if (mode === 'otp') return html(mfaForm(f.get('email')));
      if (mode === 'captcha') return html(captcha());
      return login();
    }
    if (u.pathname === '/ap/mfa') {
      stats.otpAttempts++;
      if (ctl.mfaDelay) await new Promise((r) => setTimeout(r, ctl.mfaDelay));
      if (f.get('otpCode') !== OTP) return html(mfaForm(f.get('email'), err('Der Code ist ungültig')));
      if (ctl.mfaJsRedirect) return html(page('Einen Moment', `<p>Du wirst weitergeleitet …</p><script>setTimeout(() => { location.href = '/your-orders/orders'; }, ${ctl.mfaJsRedirect});</script>`), 200, { 'set-cookie': 'sess=ok; Path=/; Max-Age=86400' });
      return login();
    }
    if (!inSess) return html('', 302, { location: '/ap/signin' });
    if (u.pathname === '/your-orders/orders') return html(orders());
    if (u.pathname === '/cpe/yourpayments/transactions') return html(page('Transaktionen', '<div>Visa ****3399 -153,20 € Bestellnr. 304-1111111-1111111</div>'));
    if (u.pathname === '/your-orders/order-details') return html(page('Bestelldetails', `<div>Bestellung ${u.searchParams.get('orderID')} LEGO 49,74 €</div>`));
    html(page('404', 'nicht gefunden'), 404);
  });
  return new Promise((ok) => srv.listen(port, '127.0.0.1', () => ok({ base: `http://127.0.0.1:${srv.address().port}`, stats, ctl, close: () => { srv.closeAllConnections?.(); srv.close(); } })));
}
