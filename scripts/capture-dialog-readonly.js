// READ-ONLY field inspector for the Eyefinity "New appointment" dialog.
// Paste into the browser console (F12 > Console) while the dialog is open.
// It only READS: no clicks, no typing, no focus, no events, no network, no changes to the page.
// It prints labels, field types and dropdown choices. It leaves out what is currently typed in each field,
// and the page address (only the path, never the query), so patient data does not end up in the output.
(() => {
  const MAX_OPTIONS = 60; // a dropdown with more choices than this is only counted, not listed
  const clip = (s, n = 70) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const visible = (el) => !!(el.offsetParent || el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden';

  // 1. Find the open dialog: the visible modal-like container holding the most fields.
  const fieldSel = 'input, select, textarea';
  const containers = [...document.querySelectorAll(
    '.modal, [role="dialog"], .dhx_cal_light, .ui-dialog, .bootbox, [class*="lightbox"], [class*="dialog"], [class*="modal"], form',
  )].filter((el) => el !== document.body && el !== document.documentElement && visible(el)); // never the whole page
  const scored = containers
    .map((el) => ({ el, n: [...el.querySelectorAll(fieldSel)].filter((f) => f.type !== 'hidden').length }))
    .filter((c) => c.n > 0)
    .sort((a, b) => a.n - b.n); // smallest container first, then pick the best fit below
  // Prefer the dialog-like container with the most fields; fall back to the biggest form.
  const dialogLike = scored.filter((c) => c.el.matches('.modal, [role="dialog"], .dhx_cal_light, .ui-dialog, .bootbox, [class*="lightbox"], [class*="dialog"], [class*="modal"]'));
  const pool = dialogLike.length ? dialogLike : scored;
  const root = pool.length ? pool.sort((a, b) => b.n - a.n)[0].el : null;
  if (!root) {
    console.warn('No open dialog or form found. Open the New appointment dialog first, then paste again.');
    return;
  }

  // 2. Work out a human label for each field, inside the dialog only.
  // Text of an element WITHOUT the fields inside it (a label that wraps a dropdown must not include its choices).
  const ownText = (el) => {
    const copy = el.cloneNode(true); // a detached copy; the page itself is not touched
    copy.querySelectorAll('select, option, textarea, input, button').forEach((n) => n.remove());
    return clip(copy.textContent);
  };
  const labelFor = (el) => {
    const byFor = el.id && root.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (byFor) return ownText(byFor);
    const aria = el.getAttribute('aria-label');
    if (aria) return clip(aria);
    const lb = el.getAttribute('aria-labelledby');
    if (lb) {
      const t = lb.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
      if (clip(t)) return clip(t);
    }
    const wrap = el.closest('label');
    if (wrap && ownText(wrap)) return ownText(wrap);
    // The text just before the field in the same row, group or cell.
    const cell = el.closest('.form-group, .row, td, tr, .dhx_wrap_section, li, div');
    const lbl = cell && cell.querySelector('label, .control-label, .dhx_cal_lsection, th');
    if (lbl) return ownText(lbl);
    return clip(el.placeholder || el.name || el.id || '');
  };

  // 3. A short path that identifies the element (id, else a few ancestors).
  const pathOf = (el) => {
    if (el.id) return `#${CSS.escape(el.id)}`;
    const parts = [];
    for (let n = el, d = 0; n && n.nodeType === 1 && n !== root && d < 4; n = n.parentElement, d++) {
      const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [n];
      parts.unshift(`${n.tagName.toLowerCase()}${same.length > 1 ? `:nth-of-type(${same.indexOf(n) + 1})` : ''}`);
    }
    return parts.join(' > ');
  };

  const fields = [...root.querySelectorAll(fieldSel)]
    .filter((el) => el.type !== 'hidden')
    .map((el) => {
      const tag = el.tagName.toLowerCase();
      const out = {
        label: labelFor(el),
        tag,
        type: tag === 'input' ? el.type : tag,
        id: el.id || null,
        name: el.name || null,
        selector: pathOf(el),
        required: el.required || el.getAttribute('aria-required') === 'true',
        disabled: el.disabled || el.readOnly,
        shown: visible(el), // false for a native select hidden behind a custom widget
        hasValue: tag === 'select' ? el.selectedIndex > 0 : el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value !== '',
      };
      const cls = clip(el.className, 80);
      if (cls) out.class = cls;
      if (el.placeholder) out.placeholder = clip(el.placeholder, 40);
      if (el.type === 'radio' || el.type === 'checkbox') out.value = clip(el.value, 40);
      if (tag === 'select') {
        const opts = [...el.options].map((o) => clip(o.textContent, 80));
        out.optionCount = opts.length;
        out.multiple = el.multiple;
        if (opts.length <= MAX_OPTIONS) out.options = opts;
      }
      return out;
    });

  // 4. Buttons, by name only (so we know what is there). Nothing is pressed.
  const buttons = [...root.querySelectorAll('button, input[type="button"], input[type="submit"], a.btn, .dhx_save_btn, .dhx_cancel_btn')]
    .filter(visible)
    .map((b) => clip(b.textContent || b.value || b.getAttribute('aria-label') || b.className, 40));

  const result = {
    capturedAt: new Date().toISOString(),
    pagePath: location.pathname,
    dialog: { tag: root.tagName.toLowerCase(), id: root.id || null, class: clip(root.className, 120) },
    fieldCount: fields.length,
    fields,
    buttons: [...new Set(buttons)],
    customWidgets: [...root.querySelectorAll('.selectpicker, .bootstrap-select, .select2, [class*="datepicker"], [class*="timepicker"]')]
      .slice(0, 20)
      .map((e) => clip(`${e.tagName.toLowerCase()}.${e.className}`, 90)),
  };

  const text = JSON.stringify(result, null, 2);
  console.log(text);
  try {
    copy(text); // Chrome DevTools helper; puts the result on your clipboard
    console.log(`Copied to clipboard (${fields.length} fields). Paste it into the chat, after checking it contains no patient details.`);
  } catch {
    console.log('Could not copy automatically: right-click the JSON above, choose "Copy object", and paste it into the chat.');
  }
})();
