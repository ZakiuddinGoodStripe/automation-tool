// READ-ONLY field inspector for Eyefinity's patient insurance screen (the form where a patient's medical or vision plan,
// member id and policyholder are entered). Used to build ChartFill's insurance fill; nothing is filled from it yet.
//
// How to use: open a TEST patient (or any patient: no values are captured) in Eyefinity, go to their insurance, and open
// the form for adding a plan (the "Add" / "New insurance" form, with its fields showing). Then press F12 > Console,
// paste this whole file, press Enter, and paste the copied JSON into the chat.
//
// It only READS: no clicks, no typing, no focus, no events, no network, no changes to the page. It prints labels, field
// types, ids/classes and dropdown choices. It leaves out what is typed in each field and the page address's query, so
// patient data does not end up in the output. Long dropdowns (such as a carrier list) are counted and only their first
// choices listed; carrier names are the practice's list, not patient data.
(() => {
  const MAX_OPTIONS = 40;
  const clip = (s, n = 70) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const visible = (el) => !!(el.offsetParent || el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden';
  const fieldSel = 'input, select, textarea';
  const countFields = (el) => [...el.querySelectorAll(fieldSel)].filter((f) => f.type !== 'hidden' && visible(f)).length;

  // 1. Where the form is: an open dialog first (the insurance form may open in one), else the content area holding the most
  //    visible fields (never the whole page, so the menus and the patient banner are left out).
  const dialogSel = '.modal.show, .modal.in, [role="dialog"], .ui-dialog, .bootbox';
  const dialogs = [...document.querySelectorAll(dialogSel)].filter((el) => visible(el) && countFields(el) > 0);
  const areas = [...document.querySelectorAll('form, main, [role="main"], .tab-pane.active, .panel, .card, section, .container, .content')]
    .filter((el) => el !== document.body && visible(el) && countFields(el) > 0);
  const pick = (list) => list.sort((a, b) => countFields(b) - countFields(a))[0] ?? null;
  const root = pick(dialogs) ?? pick(areas);
  if (!root) {
    console.warn('No insurance form found. Open the form for adding an insurance plan (with its fields showing), then paste again.');
    return;
  }

  // 2. A human label for each field, inside the form only.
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
    const cell = el.closest('.form-group, .row, td, tr, li, div');
    const lbl = cell && cell.querySelector('label, .control-label, th');
    if (lbl) return ownText(lbl);
    return clip(el.placeholder || el.name || el.id || '');
  };
  // The heading the field sits under (for example "Subscriber" or "Policyholder" vs "Patient"), when there is one.
  const sectionOf = (el) => {
    for (let n = el.parentElement; n && n !== root.parentElement; n = n.parentElement) {
      const h = [...n.children].find((c) => c.matches('h1, h2, h3, h4, h5, legend, .panel-heading, .card-header, .section-title') && !c.contains(el));
      if (h) return ownText(h);
    }
    return null;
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
        section: sectionOf(el),
        tag,
        type: tag === 'input' ? el.type : tag,
        id: el.id || null,
        name: el.name || null,
        selector: pathOf(el),
        required: el.required || el.getAttribute('aria-required') === 'true',
        disabled: el.disabled || el.readOnly,
        shown: visible(el), // false for a native select hidden behind a custom widget, or a field shown only after a choice
        hasValue: tag === 'select' ? el.selectedIndex > 0 : el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value !== '',
      };
      const cls = clip(el.className, 80);
      if (cls) out.class = cls;
      if (el.placeholder) out.placeholder = clip(el.placeholder, 40);
      if (el.getAttribute('data-bind')) out.binding = clip(el.getAttribute('data-bind'), 120); // Knockout bindings say what a field drives
      if (el.type === 'radio' || el.type === 'checkbox') out.value = clip(el.value, 40);
      if (tag === 'select') {
        const opts = [...el.options].map((o) => clip(o.textContent, 80));
        out.optionCount = opts.length;
        out.multiple = el.multiple;
        out.options = opts.slice(0, MAX_OPTIONS);
      }
      return out;
    });

  // 4. Buttons and tabs, by name only (so we know what is there and which screen this is). Nothing is pressed.
  const names = (sel) => [...new Set([...root.querySelectorAll(sel)].filter(visible).map((b) => clip(b.textContent || b.value || b.getAttribute('aria-label') || '', 40)).filter(Boolean))];

  const result = {
    capturedAt: new Date().toISOString(),
    pagePath: location.pathname,
    inDialog: dialogs.includes(root),
    form: { tag: root.tagName.toLowerCase(), id: root.id || null, class: clip(root.className, 120) },
    headings: names('h1, h2, h3, h4, legend, .panel-heading, .card-header'),
    tabs: [...new Set([...document.querySelectorAll('.nav-tabs a, [role="tab"]')].filter(visible).map((t) => clip(t.textContent, 40)).filter(Boolean))],
    fieldCount: fields.length,
    fields,
    buttons: names('button, input[type="button"], input[type="submit"], a.btn'),
    customWidgets: [...root.querySelectorAll('.selectpicker, .bootstrap-select, .select2, [class*="datepicker"], [class*="typeahead"], [class*="autocomplete"]')]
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
