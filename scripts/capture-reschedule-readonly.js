// READ-ONLY recorder for Eyefinity's right-click Cancel, Reschedule and Paste on the calendar.
// Paste into the browser console (F12 > Console) on the Eyefinity calendar. It then watches for 5 minutes while YOU work.
// When you are done, type   copy(chartfillDone())   in the console and paste the result back.
// It clicks, types and sends nothing. It records labels, buttons, menu items, the page's own code for these menu items and
// the addresses the page calls (without their values). It leaves out dialog text and anything typed, so no patient names.
(() => {
  const clip = (s, n = 80) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const cls = (el) => clip(typeof el.className === 'string' ? el.className : '', 100);
  const tag = (el) => ({ tag: el.tagName.toLowerCase(), id: el.id || null, cls: cls(el) });
  const WORDS = /^(reschedule|copy|paste|cancel|delete) appointment/i;
  const steps = [];
  const seen = new Set();
  const start = Date.now();
  const callsBefore = performance.getEntriesByType('resource').length;

  const menuNow = () => {
    const items = [...document.querySelectorAll('li, a, div, span, button, td')].filter((el) => WORDS.test(clip(el.textContent)) && clip(el.textContent).length < 45 && shown(el));
    if (!items.length) return null;
    let box = items[0];
    while (box.parentElement && !items.every((i) => box.contains(i))) box = box.parentElement;
    if (items.length === 1) box = items[0].parentElement;
    return { box: tag(box), parent: box.parentElement && tag(box.parentElement), items: items.slice(0, 20).map((i) => ({ ...tag(i), text: clip(i.textContent), data: { ...i.dataset }, onclick: clip(i.getAttribute('onclick'), 300) || null })) };
  };
  const dialogsNow = () =>
    [...document.querySelectorAll('.modal, [role="dialog"], [role="alertdialog"], .ui-dialog, .dhtmlx_modal_box, .bootbox')].filter(shown).map((d) => ({
      ...tag(d),
      buttons: [...d.querySelectorAll('button, input[type="button"], input[type="submit"], a.btn, [role="button"]')].filter(shown).map((b) => ({ ...tag(b), text: clip(b.textContent || b.value), disabled: !!b.disabled })),
      choices: [...d.querySelectorAll('input[type="radio"], input[type="checkbox"]')].filter(shown).map((r) => ({ type: r.type, id: r.id || null, name: r.name || null, label: clip(r.closest('label')?.textContent || (r.id && document.querySelector(`label[for="${CSS.escape(r.id)}"]`)?.textContent)) })),
      selects: [...d.querySelectorAll('select')].filter(shown).map((s) => ({ ...tag(s), count: s.options.length, options: s.options.length <= 25 ? [...s.options].map((o) => clip(o.text)) : null })),
      boxes: [...d.querySelectorAll('textarea, input[type="text"]')].filter(shown).map(tag),
    }));

  const look = () => {
    const now = { menu: menuNow(), dialogs: dialogsNow() };
    if (!now.menu && !now.dialogs.length) return;
    const key = JSON.stringify(now);
    if (seen.has(key) || steps.length >= 40) return;
    seen.add(key);
    steps.push({ atSecond: Math.round((Date.now() - start) / 1000), ...now });
  };
  const timer = setInterval(look, 200);
  setTimeout(() => clearInterval(timer), 5 * 60_000);

  // The page's own functions behind the menu. Code only, never data.
  const pageCode = () => {
    const found = {};
    const add = (name, f) => {
      if (Object.keys(found).length >= 25) return;
      let src = '';
      try { src = Function.prototype.toString.call(f); } catch { return; }
      if (src.includes('[native code]') || src.includes('chartfillDone')) return;
      if (/reschedul|paste|cancelAppointment|cancel.{0,20}appointment/i.test(name + src)) found[name] = src.slice(0, 2500);
    };
    for (const k of Object.getOwnPropertyNames(window)) {
      let v;
      try { v = window[k]; } catch { continue; }
      if (typeof v === 'function') add(k, v);
    }
    const jq = window.jQuery;
    if (jq?._data) {
      for (const el of [document, document.body, ...document.querySelectorAll('[class*="menu" i], [id*="menu" i], #scheduler_here, .dhx_cal_data')]) {
        const events = jq._data(el, 'events') || {};
        for (const type of ['click', 'contextmenu', 'mousedown', 'keydown']) (events[type] || []).forEach((h, i) => add(`${el.id || el.nodeName}.${type}[${i}] ${h.selector || ''}`, h.handler));
      }
    }
    return found;
  };
  // Addresses only: no query values, and ids in the path become #.
  const calls = () => {
    const out = performance.getEntriesByType('resource').slice(callsBefore).filter((e) => /xmlhttprequest|fetch/.test(e.initiatorType)).map((e) => {
      const u = new URL(e.name);
      return `${Math.max(0, Math.round((performance.timeOrigin + e.startTime - start) / 1000))}s ${u.pathname.replace(/\d+/g, '#')} (${[...u.searchParams.keys()].join(', ')})`;
    });
    return [...new Set(out)].slice(0, 80);
  };

  window.chartfillDone = () => {
    clearInterval(timer);
    return JSON.stringify({ path: location.pathname, steps, calls: calls(), code: pageCode() }, null, 1);
  };
  return 'Recording. Now use the calendar. When you are done, type: copy(chartfillDone())';
})();
