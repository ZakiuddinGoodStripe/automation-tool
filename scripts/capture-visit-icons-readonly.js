// READ-ONLY: what the small letters on Eyefinity calendar visits (N, C, ...) are made of and what they mean.
// Paste into the browser console (F12 > Console) on Appointments > Calendar, week view, with visits showing, NO dialog open.
// It only READS: no clicks, no hovering, no network, no changes. It prints no patient names or notes:
// only the icons' classes, the letter shown, their colour and their own tooltip text.
(() => {
  const clip = (v, n = 80) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const icons = {};
  for (const box of document.querySelectorAll('.dhx_cal_event .schedule-appt-title-icons')) {
    for (const el of box.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      const before = getComputedStyle(el, '::before').content;
      const key = clip(el.className, 60) || el.tagName.toLowerCase();
      const i = (icons[key] ??= {
        tag: el.tagName.toLowerCase(),
        letter: clip(el.textContent, 5) || (before && before !== 'none' ? clip(before, 8) : ''),
        title: clip(el.getAttribute('title') || el.getAttribute('data-original-title') || el.getAttribute('aria-label'), 80),
        background: cs.backgroundColor,
        color: cs.color,
        count: 0,
      });
      i.count++;
    }
  }
  // How the same icons look in the raw visit data (the HTML Eyefinity sends for each visit), without the names.
  const raw = {};
  for (const e of window.scheduler?.getEvents?.() ?? []) {
    const m = /schedule-appt-title-icons[^>]*>([\s\S]*?)<\/div>\s*<\/div>/.exec(e.text ?? '');
    const key = clip(m ? m[1] : '(none)', 200);
    const r = (raw[key] ??= { count: 0, confirmed: {}, hasNote: {} });
    r.count++;
    r.confirmed[String(e.Confirmed)] = (r.confirmed[String(e.Confirmed)] ?? 0) + 1;
    r.hasNote[String(e.NoteId != null)] = (r.hasNote[String(e.NoteId != null)] ?? 0) + 1;
  }
  // A legend, if the page has one.
  const legend = [...document.querySelectorAll('[class*="legend"], [id*="legend"]')].map((el) => clip(el.textContent, 300)).filter(Boolean).slice(0, 5);
  console.log(JSON.stringify({ icons, raw, legend }, null, 2));
})();
