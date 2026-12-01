// READ-ONLY: what the Eyefinity calendar's colours (blue / white / grey areas) and the letters on visits (N, C, ...) are.
// Paste into the browser console (F12 > Console) on Appointments > Calendar, week view, one provider chosen, NO dialog open.
// It only READS: no clicks, no events, no network, no changes. It prints no patient names, notes, phones or birth dates:
// for visit fields only their names, types and (for short code-like fields) their values.
(() => {
  const s = window.scheduler;
  if (!s) return console.warn('No scheduler on this page. Open Appointments > Calendar first.');
  const src = (f, n = 1200) => (typeof f === 'function' ? String(f).replace(/\s+/g, ' ').slice(0, n) : typeof f);
  const clip = (v, n = 60) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const PRIVATE = /name|first|last|nick|phone|email|addr|street|city|zip|note|text|dob|birth|ssn|mrn|chart|patient|guarantor|respons/i;

  // 1. The code that draws a visit (where the N / C letters come from) and colours it.
  const templates = {};
  for (const k of ['event_header', 'event_text', 'event_class', 'event_bar_text', 'tooltip_text']) templates[k] = src(s.templates?.[k]);

  // 2. Visit fields: name -> type, and for code-like fields the values seen (counts).
  const events = s.getEvents();
  const fields = {};
  for (const e of events) {
    for (const [k, v] of Object.entries(e)) {
      if (k.startsWith('_')) continue;
      const f = (fields[k] ??= { types: {}, values: {} });
      const t = v === null ? 'null' : v instanceof Date ? 'date' : typeof v;
      f.types[t] = (f.types[t] ?? 0) + 1;
      if (!PRIVATE.test(k) && (t === 'boolean' || t === 'number' || (t === 'string' && String(v).length <= 25))) {
        const key = clip(v, 25);
        f.values[key] = (f.values[key] ?? 0) + 1;
      }
    }
  }
  for (const f of Object.values(fields)) if (Object.keys(f.values).length > 15) f.values = `${Object.keys(f.values).length} different values`;

  // 3. Calendar entries that are not patient visits ("Exception", "Closed", ...): their text and class.
  const blocks = {};
  for (const e of events.filter((e) => !e.PatientId)) {
    let css = '';
    try { css = clip(s.templates?.event_class?.(e.start_date, e.end_date, e), 60); } catch { css = '(could not read)'; }
    const key = `${clip(e.text, 40)} | class: ${css}`;
    blocks[key] = (blocks[key] ?? 0) + 1;
  }

  // 4. Shaded time areas (DHTMLX "marked timespans"): what the page set, and how the visible ones look.
  const marked = {};
  const mt = s._marked_timespans;
  if (mt) {
    for (const [type, byDay] of Object.entries(mt)) {
      for (const [day, list] of Object.entries(byDay ?? {})) {
        for (const span of Object.values(list ?? {}).flat()) {
          if (!span || typeof span !== 'object') continue;
          const key = `type ${type} | css ${clip(span.css, 50)} | html ${clip(span.html, 30)}`;
          marked[key] = (marked[key] ?? 0) + 1;
        }
        void day;
      }
    }
  }
  const shown = {};
  for (const el of document.querySelectorAll('.dhx_cal_data [class*="marked"], .dhx_cal_data [class*="timespan"], .dhx_cal_data [class*="block"]')) {
    const cs = getComputedStyle(el);
    const key = `${clip(el.className, 80)} | bg ${cs.backgroundColor}`;
    shown[key] = (shown[key] ?? 0) + 1;
  }

  // 5. The page's own code that sets those areas (office hours, blocked time, closed).
  const setters = {};
  for (const k of ['addMarkedTimespan', 'blockTime', 'markTimespan', 'deleteMarkedTimespan', 'checkLimitViolation', 'isBlocked']) setters[k] = typeof s[k];
  const pageFunctions = Object.keys(window)
    .filter((k) => /block|timespan|marked|closed|office.?hours|schedule.?template|resource.?schedule|exception|availab/i.test(k))
    .slice(0, 40)
    .map((k) => ({ name: k, type: typeof window[k], code: typeof window[k] === 'function' ? src(window[k], 600) : undefined }));

  // 6. Event handlers that may refuse a time (onBeforeEventCreated, onEmptyClick, ...): their code.
  const handlers = {};
  for (const name of ['onbeforeeventcreated', 'onemptyclick', 'onbeforelightbox', 'onlimitviolation', 'onbeforedrag']) {
    const list = s[`ev_${name}`];
    const fns = Array.isArray(list) ? list : list && typeof list === 'object' ? Object.values(list) : [];
    // DHTMLX wraps them; the real ones are kept on the wrapper's closure, so only the count is reliable here.
    handlers[name] = fns.length;
  }

  console.log(JSON.stringify({ templates, fields, blocks, marked, shown, setters, pageFunctions, handlers }, null, 2));
})();
