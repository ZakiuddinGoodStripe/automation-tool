// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { ensureRows, prepareExam, rowsNeeded } from './examRows';

function page(options = '<option value="0">Select</option><option value="8671">Dr. Priya Bhuta</option>') {
  const doc = new JSDOM(`<select id="provider">${options}</select>
    <button id="btnMoreProcedure"></button><button id="btnMorePqrs"></button>
    <table><tbody><tr data-row-type="exam"></tr><tr data-row-type="procedure"></tr><tr data-row-type="pqrs"></tr></tbody></table>`).window.document;
  const clicks = { procedure: 0, pqrs: 0 };
  for (const [id, kind] of [['btnMoreProcedure', 'procedure'], ['btnMorePqrs', 'pqrs']] as const) {
    doc.getElementById(id)!.addEventListener('click', () => {
      clicks[kind] += 1;
      const rows = doc.querySelectorAll(`tr[data-row-type="${kind}"]`);
      const row = doc.createElement('tr');
      row.setAttribute('data-row-type', kind);
      rows[rows.length - 1]!.after(row);
    });
  }
  return { doc, clicks, count: (kind: string) => doc.querySelectorAll(`tr[data-row-type="${kind}"]`).length };
}

describe('rowsNeeded', () => {
  it('is the highest numbered row with a value', () => {
    expect(rowsNeeded({}, 'procedure')).toBe(0);
    expect(rowsNeeded({ 'procedure.cpt': '92134' }, 'procedure')).toBe(1);
    expect(rowsNeeded({ 'procedure.cpt': '92134', 'procedure4.cpt': '0509T', 'procedure2.cpt': '' }, 'procedure')).toBe(4);
    expect(rowsNeeded({ 'procedure3.diagnoses': [] }, 'procedure')).toBe(0);
    expect(rowsNeeded({ 'procedure9.cpt': 'x' }, 'procedure')).toBe(8);
    expect(rowsNeeded({ 'pqrs3.cpt': '0014F', 'procedure5.cpt': 'x' }, 'pqrs')).toBe(3);
    expect(rowsNeeded({ 'pqrs5.cpt': '0014F' }, 'pqrs')).toBe(4);
  });
});

describe('ensureRows', () => {
  it('adds only the rows that are missing', async () => {
    const { doc, clicks, count } = page();
    expect(await ensureRows(doc, 'procedure', 3)).toBeNull();
    expect(count('procedure')).toBe(3);
    expect(clicks.procedure).toBe(2);
    expect(await ensureRows(doc, 'procedure', 2)).toBeNull(); // never removes, never adds
    expect(clicks.procedure).toBe(2);
    expect(clicks.pqrs).toBe(0);
  });
  it('reports a missing button or a click that adds nothing', async () => {
    const { doc } = page();
    doc.getElementById('btnMorePqrs')!.remove();
    expect(await ensureRows(doc, 'pqrs', 2)).toContain('Could not add');
    const stuck = page();
    stuck.doc.getElementById('btnMoreProcedure')!.replaceWith(stuck.doc.createElement('button'));
    stuck.doc.querySelector('button')!.id = 'btnMoreProcedure';
    expect(await ensureRows(stuck.doc, 'procedure', 2, 150)).toContain('did not add');
  });
});

describe('prepareExam', () => {
  it('adds rows and resolves the provider', async () => {
    const { doc, count } = page();
    const r = await prepareExam(doc, { provider: 'Bhuta, Priya', procedureRows: 2, pqrsRows: 1 });
    expect(r).toEqual({ ok: true, provider: { ok: true, text: 'Dr. Priya Bhuta' }, problems: [] });
    expect(count('procedure')).toBe(2);
    expect(count('pqrs')).toBe(1);
  });
  it('flags a provider that matches no option', async () => {
    const r = await prepareExam(page().doc, { provider: 'Rao, Sam', procedureRows: 0, pqrsRows: 0 });
    expect(r).toMatchObject({ ok: true, provider: { ok: false } });
  });
  it('fails when the form never loads', async () => {
    const r = await prepareExam(page('<option value="0">Select</option>').doc, { procedureRows: 0, pqrsRows: 0 }, 150);
    expect(r).toMatchObject({ ok: false });
  });
});
