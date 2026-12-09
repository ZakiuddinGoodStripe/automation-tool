// Read-only. Paste into DevTools Console on the Eyefinity Appointments > Calendar tab, with the provider and the week of
// DATE showing. Prints how the calendar shades DATE and whether Eyefinity itself blocks the times below. No patient data.
(() => {
  const DATE = '2026-12-11'; // the day to check
  const TIMES = ['11:40', '11:45', '12:10']; // starts to test, 20 minutes each
  const s = window.scheduler;
  const [y, m, d] = DATE.split('-').map(Number);
  const day = new Date(y, m - 1, d);
  const st = s.getState();
  const columns = [...document.querySelectorAll('.dhx_cal_data .dhx_scale_holder, .dhx_cal_data .dhx_scale_holder_now')];
  const toTime = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.round(min % 60)).padStart(2, '0')}`;
  const hourPx = s.config.hour_size_px;
  const first = (s.config.first_hour || 0) * 60;
  const out = {
    week: [st.min_date.toDateString(), st.max_date.toDateString()],
    dayOfWeek: day.getDay(),
    config: { hour_size_px: hourPx, first_hour: s.config.first_hour, start_on_monday: s.config.start_on_monday, time_step: s.config.time_step },
    headers: [...document.querySelectorAll('.dhx_cal_header > div')].map((h) => h.textContent.trim()),
    columns: columns.map((c) => ({
      columnIndex: c.dataset.columnIndex,
      spans: [...c.querySelectorAll('.dhx_marked_timespan')].map((e) => ({
        css: e.className.replace('dhx_marked_timespan', '').trim(),
        from: toTime(first + (parseFloat(e.style.top) / hourPx) * 60),
        to: toTime(first + ((parseFloat(e.style.top) + parseFloat(e.style.height)) / hourPx) * 60),
        text: e.textContent.trim(),
      })),
    })),
    blocked: TIMES.map((t) => {
      const [h, mi] = t.split(':').map(Number);
      const ev = { start_date: new Date(y, m - 1, d, h, mi), end_date: new Date(y, m - 1, d, h, mi + 20) };
      let block = 'n/a';
      try { block = s.checkInMarkedTimespan ? s.checkInMarkedTimespan(ev, 'dhx_time_block') : 'no checkInMarkedTimespan'; } catch (e) { block = 'error: ' + e.message; }
      let limit = 'n/a';
      try { limit = s.checkLimitViolation ? s.checkLimitViolation(ev) : 'no checkLimitViolation'; } catch (e) { limit = 'error: ' + e.message; }
      return { time: t, inBlockedTime: block, passesLimits: limit };
    }),
  };
  copy(JSON.stringify(out, null, 2));
  console.log(out);
  return 'Copied to the clipboard: paste it back to Claude.';
})();
