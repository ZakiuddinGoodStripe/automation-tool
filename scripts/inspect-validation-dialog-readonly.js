// Read-only. Paste into DevTools Console on the Eyefinity tab WHILE the "Appointment Validation" dialog is showing.
// Prints how that dialog is built (ids, classes, button texts, whether each part shows) so ChartFill can find its
// "Schedule appointment" button. It clicks nothing and reads no patient data.
(() => {
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const titleNodes = [...document.querySelectorAll('body *')].filter(
    (el) => [...el.childNodes].some((n) => n.nodeType === 3 && /Appointment Validation/i.test(n.nodeValue)),
  );
  const describe = (el) => ({
    tag: el.tagName.toLowerCase(),
    id: el.id || undefined,
    class: el.className && typeof el.className === 'string' ? el.className : undefined,
    shown: shown(el),
    display: getComputedStyle(el).display,
    visibility: getComputedStyle(el).visibility,
    opacity: getComputedStyle(el).opacity,
    inIframe: window.top !== window,
  });
  const dialogs = titleNodes.map((t) => {
    let box = t;
    while (box.parentElement && !box.querySelector('button, input[type="button"], input[type="submit"], a.btn')) box = box.parentElement;
    const root = t.closest('.modal, .ui-dialog, .bootbox, [role="dialog"]') || box;
    return {
      title: describe(t),
      root: describe(root),
      ancestors: (() => { const out = []; for (let a = root; a && a !== document.body; a = a.parentElement) out.push(describe(a)); return out; })(),
      buttons: [...root.querySelectorAll('button, input[type="button"], input[type="submit"], a')].map((b) => ({
        ...describe(b),
        text: (b.value || b.textContent || '').replace(/\s+/g, ' ').trim(),
        html: b.outerHTML.slice(0, 300),
      })),
      sections: [...root.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent || '').trim()).map((e) => ({
        text: e.textContent.replace(/\s+/g, ' ').trim().slice(0, 120),
        shown: shown(e),
      })),
    };
  });
  const out = { url: location.pathname, iframes: document.querySelectorAll('iframe').length, yesButton: !!document.querySelector('#btnValidationModalYes'), dialogs };
  copy(JSON.stringify(out, null, 2));
  console.log(out);
  return 'Copied to the clipboard: paste it back to Claude.';
})();
