// READ-ONLY field inspector for Eyefinity's "Add New Patient" form (opened by "+ Patient" inside the Add Appointment dialog).
// Use: search for a name nobody has, press "+ Patient", wait until the Title/Suffix lists have loaded, then paste this
// into the browser console (F12 > Console). Do not type anything into the form first.
// It only READS: no clicks, no typing, no focus, no events, no network, no changes to the page.
// It prints, for each field: label, whether Eyefinity marks it required, length limits, input masks/validation hints,
// and every dropdown choice (value and text). It never prints what is typed in a field, and only the page path.
// Purpose: check that what the dr-priya-scheduler New appointment form accepts is what this form accepts.
(() => {
  const clip = (s, n = 80) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const style = (el) => el.ownerDocument.defaultView.getComputedStyle(el);
  const visible = (el) => style(el).display !== 'none' && style(el).visibility !== 'hidden' && el.getClientRects().length > 0;

  // 1. The form is told apart by a SHOWN primary-phone box (the appointment form stays in the DOM next to it).
  // The calendar may sit in a frame, so this page and every frame it can read are searched.
  const docs = [document];
  for (let i = 0; i < docs.length; i++) {
    for (const f of docs[i].querySelectorAll('iframe, frame')) {
      try { if (f.contentDocument) docs.push(f.contentDocument); } catch { /* another site's frame: not readable */ }
    }
  }
  const phones = docs.flatMap((d) => [...d.querySelectorAll('input[id$="primaryPhone"]')]);
  const phone = phones.find((el) => /^ui-id-\d+_primaryPhone$/.test(el.id) && visible(el)) || phones.find(visible);
  if (!phone) {
    console.warn('Add New Patient form not found. Press "+ Patient" in the Add Appointment dialog first, then paste again.', {
      framesSearched: docs.length,
      framesOnPage: docs.reduce((n, d) => n + d.querySelectorAll('iframe, frame').length, 0),
      primaryPhoneBoxes: phones.map((el) => ({ id: el.id, shown: visible(el) })),
      addApptModalOpen: docs.some((d) => { const m = d.getElementById('addApptModal'); return !!m && style(m).display !== 'none'; }),
    });
    return;
  }
  const doc = phone.ownerDocument; // the rest reads the frame the form is in
  const prefix = phone.id.slice(0, -'primaryPhone'.length); // e.g. "ui-id-8_"; it changes every time the form opens
  // The smallest container that holds this form's own fields (the ones sharing the prefix).
  let root = phone.closest('form') || phone.parentElement;
  while (root.parentElement && root.querySelectorAll(`[id^="${CSS.escape(prefix)}"]`).length < 10) root = root.parentElement;

  // 2. Labels, without the text of any field inside them.
  const ownText = (el) => {
    const copy = el.cloneNode(true); // detached copy; the page is not touched
    copy.querySelectorAll('select, option, textarea, input, button').forEach((n) => n.remove());
    return clip(copy.textContent);
  };
  const labelFor = (el) => {
    const byFor = el.id && doc.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (byFor) return ownText(byFor);
    if (el.getAttribute('aria-label')) return clip(el.getAttribute('aria-label'));
    const wrap = el.closest('label');
    if (wrap && ownText(wrap)) return ownText(wrap);
    const cell = el.closest('.form-group, td, li, .row, div');
    const lbl = cell && cell.querySelector('label, .control-label, th');
    return lbl ? ownText(lbl) : '';
  };

  // 3. Validation rules jQuery Validate holds for the form, if the page uses it (read from its own data; nothing runs).
  const form = phone.closest('form');
  let rules = null;
  try {
    const $ = doc.defaultView.jQuery;
    const v = form && $ && $.data(form, 'validator');
    // A RegExp would print as {}: its pattern is kept as text instead.
    if (v && v.settings && v.settings.rules) rules = JSON.parse(JSON.stringify(v.settings.rules, (k, x) => (Object.prototype.toString.call(x) === '[object RegExp]' ? `/${x.source}/${x.flags}` : x)));
  } catch { /* not available */ }

  // Attributes that say what a field accepts. data-* attributes are included (masks, validation), clipped.
  const hints = (el) => {
    const out = {};
    for (const a of el.attributes) {
      if (/^(maxlength|minlength|pattern|inputmode|min|max|step|autocomplete|aria-required)$/.test(a.name) || a.name.startsWith('data-')) {
        out[a.name] = clip(a.value, 120);
      }
    }
    return out;
  };

  const fields = [...root.querySelectorAll('input, select, textarea')]
    .filter((el) => !/patientSearch_/.test(el.className)) // the hidden search boxes share suffixes; not this form
    .map((el) => {
      const tag = el.tagName.toLowerCase();
      const label = labelFor(el);
      const out = {
        key: el.id && el.id.startsWith(prefix) ? el.id.slice(prefix.length) : el.id || null, // e.g. "firstName"
        name: el.name || null,
        label,
        type: tag === 'input' ? el.type : tag,
        shown: visible(el), // false for a native select behind a custom widget, or a hidden field
        required: el.required || el.getAttribute('aria-required') === 'true' || /\*/.test(label),
        disabled: el.disabled || el.readOnly,
        class: clip(el.className, 100) || undefined, // classes such as "ssn", "phone", "zip" often drive input masks
        placeholder: el.placeholder ? clip(el.placeholder, 40) : undefined,
        ...hints(el),
      };
      if (el.type === 'radio' || el.type === 'checkbox') {
        out.value = clip(el.value, 40);
        out.checkedByDefault = el.defaultChecked; // a default, not something typed
      } else if (tag !== 'select') {
        out.hasValue = el.value !== ''; // only whether, never what
      }
      if (tag === 'select') {
        out.options = [...el.options].map((o) => ({ value: clip(o.value, 60), text: clip(o.textContent, 80) }));
        out.selectedIndex = el.selectedIndex; // which choice it starts on (e.g. phone type starts on Mobile)
      }
      return out;
    });

  // Labels Eyefinity shows with a required marker, in case the marker is not on the label element itself.
  const starred = [...root.querySelectorAll('.required, .req, [class*="required"]')]
    .filter(visible)
    .map((e) => clip(e.closest('.form-group, td, li, div')?.textContent || e.textContent, 60));

  const result = {
    capturedAt: new Date().toISOString(),
    pagePath: location.pathname,
    form: { tag: root.tagName.toLowerCase(), id: root.id || null, class: clip(root.className, 120) },
    fieldCount: fields.length,
    fields,
    validatorRules: rules,
    requiredMarkers: [...new Set(starred)],
  };

  const text = JSON.stringify(result, null, 2);
  console.log(text);
  try {
    copy(text); // Chrome DevTools helper; puts the result on the clipboard
    console.log(`Copied to clipboard (${fields.length} fields). Check it holds no patient details, then save it or paste it into the chat.`);
  } catch {
    console.log('Could not copy automatically: right-click the JSON above, choose "Copy object", and paste it into the chat.');
  }
})();
