// Laeuft IM Browser auf der Amazon-Seite (page.evaluate): liefert nur den Inhalt, den das Budget-Tool auswertet.
// Kopfzeile, Fusszeile, Empfehlungen, Chat, Adress-Einblendungen, Skripte und fast alle Attribute fallen weg –
// eine Bestellseite schrumpft so von ueber 350.000 auf wenige zehntausend Zeichen und wird nicht mehr abgeschnitten.
export function compactInPage() {
  const root = document.body.cloneNode(true);
  const drop = ['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'link', 'meta', 'video', 'form', 'header', 'footer',
    '#navbar', '#nav-belt', '#nav-main', '#navFooter', '#rhf', '#skiplink', '#shortcut-menu', '[id^="rufus"]', '[id^="nav-"]', '[class*="rufus"]',
    '.a-carousel-container', '[data-a-carousel-options]', '[cel_widget_id*="carousel"]', '[cel_widget_id*="rhf"]', '.a-popover-preload',
    '[data-component="itemConnections"]', '.yohtmlc-recipient', '[data-component="shippingAddress"]'];
  for (const sel of drop) for (const el of root.querySelectorAll(sel)) el.remove();
  const keep = new Set(['class', 'id', 'href', 'src', 'alt', 'data-testid', 'data-component']);
  for (const el of root.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      if (!keep.has(a.name)) el.removeAttribute(a.name);
      else if (a.name === 'href') {
        // Kundennummern und Verfolgungsangaben stecken in den Parametern: nur Pfad (und die Bestellnummer) behalten
        const m = /orderI[dD]=([\d-]+)/.exec(a.value), path = a.value.split(/[?#]/)[0];
        el.setAttribute('href', /^javascript:/i.test(path) ? '#' : path.slice(0, 200) + (m ? `?orderID=${m[1]}` : ''));
      } else if (a.name === 'src' && a.value.startsWith('data:')) el.removeAttribute('src');
    }
  }
  // leere Huellen entfernen (mehrfach, von innen nach aussen)
  for (let i = 0; i < 6; i++) for (const el of root.querySelectorAll('div, span, li, ul, i, a')) {
    if (!el.children.length && !el.textContent.trim() && !el.getAttribute('data-testid')) el.remove();
  }
  return root.innerHTML.replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ').slice(0, 400000);
}
