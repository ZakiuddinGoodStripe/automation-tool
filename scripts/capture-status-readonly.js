// READ-ONLY inspector for the status radios and the buttons of the Eyefinity appointment dialog.
// Run it twice and paste both outputs back:
//   1. with "Add Appointment" open (a new slot), and
//   2. with an EXISTING appointment open (the dialog you get when you open a booked visit).
// If right-clicking a booked visit shows a menu, also run it once with that menu open.
// Paste into the browser console (F12 > Console). It only READS: no clicks, typing, focus, events or network.
// It prints radio groups, buttons and menu items. It never prints what is typed in a field, and no patient names.
(() => {
  const clip = (s, n = 60) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const shown = (el) => getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden' && el.getClientRects().length > 0;

  // The open dialog: #addApptModal is position:fixed, so check computed display rather than offsetParent.
  const dialogs = [...document.querySelectorAll('.modal, [role="dialog"], .ui-dialog')].filter(shown);
  const root = dialogs.sort((a, b) => b.querySelectorAll('input').length - a.querySelectorAll('input').length)[0];

  const labelOf = (el) => {
    const byFor = el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (byFor) return clip(byFor.textContent);
    const wrap = el.closest('label');
    if (wrap) return clip(wrap.textContent);
    return clip(el.nextSibling?.textContent || el.parentElement?.textContent);
  };
  const headingOf = (el) => {
    // The nearest heading-like text above the radio group ("Confirmation Status", "Appointment Status").
    for (let n = el.parentElement, d = 0; n && n !== root && d < 6; n = n.parentElement, d++) {
      const h = n.querySelector('h1,h2,h3,h4,h5,legend,.control-label,strong,b');
      if (h && !h.contains(el)) return clip(h.textContent);
    }
    return null;
  };
  const cls = (el) => clip(el.className && typeof el.className === 'string' ? el.className : '', 80);

  const out = { path: location.pathname, dialog: null, menus: [] };

  if (root) {
    const radios = [...root.querySelectorAll('input[type="radio"]')];
    const groups = {};
    for (const r of radios) {
      const g = (groups[r.name || '(no name)'] ??= { name: r.name || null, heading: headingOf(r), options: [] });
      g.options.push({ label: labelOf(r), value: r.value, id: r.id || null, cls: cls(r), checked: r.checked, disabled: r.disabled, shown: shown(r) });
    }
    out.dialog = {
      id: root.id || null,
      cls: cls(root),
      title: clip(root.querySelector('.modal-title, .ui-dialog-title, h1, h2, h3, h4')?.textContent),
      radioGroups: Object.values(groups),
      buttons: [...root.querySelectorAll('button, input[type="button"], input[type="submit"], a.btn')]
        .filter(shown)
        .map((b) => ({ text: clip(b.textContent || b.value), id: b.id || null, cls: cls(b), type: b.type || null, disabled: !!b.disabled })),
    };
  }

  // Any open context or dropdown menu (e.g. right-click on a booked visit).
  for (const m of document.querySelectorAll('.dropdown-menu, .context-menu, [class*="contextmenu"], [class*="context-menu"], .dhx_menu, [role="menu"]')) {
    if (!shown(m)) continue;
    out.menus.push({ cls: cls(m), id: m.id || null, items: [...m.querySelectorAll('li, a, [role="menuitem"]')].filter(shown).map((i) => clip(i.textContent)).filter(Boolean).slice(0, 40) });
  }

  if (!root && !out.menus.length) console.warn('No open dialog or menu found. Open the appointment dialog first, then paste again.');
  console.log(JSON.stringify(out, null, 2));
})();
