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
// Bestellliste und Detailseite im Aufbau von amazon.de (Stand 31.12.2026), mit Ballast, der nicht geliefert werden soll
const junk = `<header id="navbar"><a href="/x">Hallo, Erika Muster</a></header><div id="rhf"><div class="a-carousel-container" data-a-carousel-options="{&quot;x&quot;:1}">Empfehlung ${'x'.repeat(5000)}</div></div><script>var kunde = "geheim";</script>`;
const card = (id, title) => `<div class="order-card js-order-card" data-csa-c-id="abc"><div class="order-header"><ul><li class="order-header__header-list-item"><span>Bestellung aufgegeben</span><span>30. Dezember 2026</span></li><li class="order-header__header-list-item"><span>Summe</span><span>49,74 €</span></li>
  <li class="order-header__header-list-item"><div class="yohtmlc-recipient"><div class="a-popover-preload">Erika Muster Musterweg 1</div></div></li><li><div class="yohtmlc-order-id"><span>Bestellnr.</span><span>${id}</span></div><a href="/your-orders/order-details?orderID=${id}&amp;ref=kunde123">Bestelldetails anzeigen</a></li></ul></div>
  <div class="delivery-box"><span class="delivery-box__primary-text">Zugestellt</span><div class="item-box"><div class="product-image"><a href="/dp/B000000001?ref=kunde123"><img alt="${title}" src="https://m.media-amazon.com/images/I/x.jpg" data-a-hires="y"></a></div><div class="yohtmlc-product-title"><a href="/dp/B000000001">${title}</a></div></div></div></div>`;
const PAGES = [['304-1111111-1111111', '304-2222222-2222222'], ['304-3333333-3333333']];
const orders = (pg) => page('Meine Bestellungen', `${junk}<div>Ein Artikel wurde zurückgerufen: 603-9999999-9999999</div>${(PAGES[pg] ?? []).map((id, i) => card(id, `LEGO ${id.slice(4, 5)}`)).join('')}
  <ul class="a-pagination"><li class="a-selected"><a href="/your-orders/orders?timeFilter=months-3&amp;page=0">1</a></li><li class="a-normal"><a href="/your-orders/orders?timeFilter=months-3&amp;page=1">2</a></li><li class="a-last"><a href="#">Weiter</a></li></ul>`);
const details = (id) => page('Bestelldetails', `${junk}<div data-component="orderDate">30. Dezember 2026</div><div data-component="orderId">${id}</div><div data-component="shippingAddress">Erika Muster Musterweg 1</div>
  <div data-component="shipments"><div data-component="purchasedItems"><div><div data-component="purchasedItemsLeftGrid"><div data-component="itemImage"><img alt="LEGO" src="https://m.media-amazon.com/images/I/x.jpg"></div></div><div data-component="purchasedItemsRightGrid"><div data-component="itemTitle"><a href="/dp/B000000001?ref=k">LEGO</a></div><div data-component="unitPrice"><span class="a-offscreen">49,74€</span></div></div></div></div></div>`);
export function startMock(port = 0) {
  const stats = { pwAttempts: 0, otpAttempts: 0, details: [] };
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
    if (u.pathname === '/your-orders/orders') return html(orders(Number(u.searchParams.get('page') ?? 0)));
    if (u.pathname === '/cpe/yourpayments/transactions') return html(page('Transaktionen', '<div>Visa ****3399 -153,20 € Bestellnr. 304-1111111-1111111</div>'));
    if (u.pathname === '/your-orders/order-details') { stats.details.push(u.searchParams.get('orderID')); return html(details(u.searchParams.get('orderID'))); }
    html(page('404', 'nicht gefunden'), 404);
  });
  return new Promise((ok) => srv.listen(port, '127.0.0.1', () => ok({ base: `http://127.0.0.1:${srv.address().port}`, stats, ctl, close: () => { srv.closeAllConnections?.(); srv.close(); } })));
}
