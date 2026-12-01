// READ-ONLY: how the Eyefinity calendar (DHTMLX Scheduler) opens its Add Appointment dialog.
// Paste into the browser console (F12 > Console) on Appointments > Calendar, with NO dialog open.
// It only READS the scheduler's settings and the page's own handler code: no clicks, no events, no network, no changes.
// It prints no patient data (no appointments, no names).
(() => {
  const s = window.scheduler;
  if (!s) return console.warn('No scheduler on this page. Open Appointments > Calendar first.');
  const src = (f, n = 600) => (typeof f === 'function' ? String(f).replace(/\s+/g, ' ').slice(0, n) : typeof f);
  const out = {
    version: s.version || null,
    config: Object.fromEntries(
      ['dblclick_create', 'details_on_create', 'details_on_dblclick', 'drag_create', 'readonly', 'time_step', 'first_hour', 'last_hour', 'hour_size_px', 'scroll_hour', 'xml_date', 'api_date']
        .map((k) => [k, s.config?.[k]]),
    ),
    has: Object.fromEntries(['addEventNow', 'showLightbox', 'startLightbox', 'getActionData', 'setCurrentView', 'getState'].map((k) => [k, typeof s[k]])),
    // Overridden functions show the page's own code instead of the library's.
    showLightbox: src(s.showLightbox),
    addEventNow: src(s.addEventNow, 300),
    // Handlers the page attached (DHTMLX keeps them as ev_<name> lists).
    handlers: {},
  };
  for (const key of Object.keys(s)) {
    if (!/^ev_/.test(key)) continue;
    const list = s[key];
    const fns = Array.isArray(list) ? list : list && typeof list === 'object' ? Object.values(list) : typeof list === 'function' ? [list] : [];
    const name = key.slice(3);
    if (/click|lightbox|create|add|empty|drag/i.test(name)) out.handlers[name] = fns.filter((f) => typeof f === 'function').map((f) => src(f, 500));
    else out.handlers[name] = `${fns.length} handler(s)`;
  }
  // Anything on window that looks like the page's own appointment-dialog code.
  out.pageFunctions = Object.keys(window)
    .filter((k) => /appt|appointment|lightbox|addAppt|newAppt/i.test(k))
    .slice(0, 40)
    .map((k) => ({ name: k, type: typeof window[k], code: typeof window[k] === 'function' ? src(window[k], 300) : undefined }));
  console.log(JSON.stringify(out, null, 2));
})();
