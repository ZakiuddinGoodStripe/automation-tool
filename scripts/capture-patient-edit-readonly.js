// READ-ONLY: the fields and buttons of an EXISTING patient's edit page in Eyefinity, for writing changed details back.
// Open a TEST patient's Demographics page, switch to editing if the page needs that (do NOT press Save), then paste this
// into the browser console (F12 > Console). It only READS: no clicks, no events, no network, no changes.
// It prints no patient values: only field ids, types, labels, whether each is filled, and the choices of the fixed lists.
(() => {
  const mask = (s) => String(s ?? '').replace(/\d{5,}/g, '#');
  const clip = (s, n = 60) => mask(s).replace(/\s+/g, ' ').trim().slice(0, n);
  const LISTS = /race|ethnic|language|phonetype|communication|state|suffix|title/i;
  const shown = (el) => el.getClientRects().length > 0;
  const labelOf = (el) => {
    const byFor = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
    const near = byFor ?? el.closest('.form-group, td, li')?.querySelector('label');
    return clip(near?.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder'), 40);
  };

  const fields = [...document.querySelectorAll('input, select, textarea')]
    .filter((el) => !/token|password/i.test(`${el.type} ${el.id} ${el.name}`))
    .map((el) => ({
      tag: el.tagName.toLowerCase(),
      type: el.type,
      id: mask(el.id),
      name: mask(el.getAttribute('name')),
      label: labelOf(el),
      shown: shown(el),
      disabled: el.disabled || el.readOnly === true,
      required: el.required || /requiredField/.test(el.className),
      maxLength: el.maxLength > 0 ? el.maxLength : undefined,
      filled: el.type === 'checkbox' || el.type === 'radio' ? undefined : !!el.value,
      options: el.tagName === 'SELECT' && LISTS.test(`${el.id} ${el.name}`) ? [...el.options].map((o) => clip(o.text, 40)) : undefined,
    }));

  const buttons = [...document.querySelectorAll('button, input[type="button"], input[type="submit"], a.btn')]
    .map((b) => ({ text: clip(b.textContent || b.value, 30), id: mask(b.id), class: clip(b.className, 60), shown: shown(b) }))
    .filter((b) => /save|edit|cancel|update|close|undo/i.test(`${b.text} ${b.id} ${b.class}`));

  const forms = [...document.forms].map((f) => ({ id: mask(f.id), name: mask(f.getAttribute('name')), action: mask(new URL(f.action || location.href, location.href).pathname), method: f.method }));

  // The addresses the page has already called (paths only), to learn how it loads and saves a patient.
  const calls = [...new Set(performance.getEntriesByType('resource')
    .map((e) => new URL(e.name, location.href))
    .filter((u) => /patient|demograph/i.test(u.pathname))
    .map((u) => `${u.pathname.replace(/\d{3,}/g, '#')}${[...u.searchParams.keys()].length ? `?${[...u.searchParams.keys()].join('&')}` : ''}`))];

  const out = JSON.stringify({
    path: location.pathname.replace(/\d{3,}/g, '#'),
    hashShape: clip(location.hash.replace(/\d+/g, '#')),
    queryKeys: [...new URL(location.href).searchParams.keys()],
    inFrames: document.querySelectorAll('iframe').length,
    forms, buttons, calls, fields,
  }, null, 1);
  console.log(out);
  if (typeof copy === 'function') { copy(out); console.log('Copied to the clipboard.'); }
  return `${fields.length} fields captured`;
})();
