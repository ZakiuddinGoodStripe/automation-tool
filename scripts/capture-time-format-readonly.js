// READ-ONLY. Paste into the browser console (F12 > Console) with the Eyefinity New appointment dialog open.
// Shows how the dialog's time box is written and whether the date lives in a field. Changes nothing.
// Fields whose name suggests a patient, name, MRN, SSN or birth date are never exported.
(() => {
  const clip = (s, n = 80) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const t = document.querySelector('#appointmentTime');
  if (!t) { console.warn('Open the New appointment dialog first, then paste again.'); return; }
  const dlg = t.closest('.modal, [role="dialog"]') || document.body;
  const sensitive = /patient|mrn|ssn|name|birth|dob/i; // never export these
  const hidden = [...dlg.querySelectorAll('input[type="hidden"]')]
    .filter((e) => /date|time|start|resource|provider|duration/i.test(`${e.name} ${e.id}`) && !sensitive.test(`${e.name} ${e.id}`))
    .map((e) => ({ id: e.id || null, name: e.name || null, value: clip(e.value, 40) }));
  const out = {
    appointmentTime: { value: t.value, placeholder: t.placeholder || null, maxLength: t.maxLength > 0 ? t.maxLength : null, readOnly: t.readOnly, disabled: t.disabled, className: clip(t.className, 60) },
    dialogHeading: clip(dlg.querySelector('.modal-title, .modal-header, h1, h2, h3, h4')?.textContent, 100),
    selectedDuration: document.querySelector('#appointmentDuration')?.selectedOptions[0]?.text ?? null,
    dateLikeInputs: [...dlg.querySelectorAll('input.hasDatepicker, input[type="date"]')]
      .filter((e) => !sensitive.test(`${e.name} ${e.id} ${e.className}`))
      .map((e) => ({ id: e.id || null, name: e.name || null, shown: !!(e.offsetParent || e.getClientRects().length), value: clip(e.value, 20) }))
      .slice(0, 10),
    hiddenFields: hidden.slice(0, 15),
  };
  const text = JSON.stringify(out, null, 2);
  console.log(text);
  try { copy(text); console.log('Copied to clipboard.'); } catch { console.log('Could not copy automatically; copy the JSON above.'); }
})();
