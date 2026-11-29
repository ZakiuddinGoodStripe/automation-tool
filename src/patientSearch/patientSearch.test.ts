import { describe, expect, it } from 'vitest';
import { buildSearchBody, queryProblem, searchEhrPatients, toRows, verifyEhrPatient, type PatientQuery, type PatientRow, type SearchDeps } from './patientSearch';
import type { PatientDetails } from '../appointments/appointments';

const details = (over: Partial<PatientDetails> = {}): PatientDetails => ({
  dateOfBirth: '03/12/1985', gender: 'F', phone: '5551234567', email: 'm@example.com',
  address: '1 Main St', city: 'Austin', state: 'TX', zip: '73301', ...over,
});
const q = (over: Partial<PatientQuery> = {}): PatientQuery => ({
  firstName: '', lastName: 'gillis', dateOfBirth: '', phone: '', zip: '', mrn: '', includeInactive: false, includeResponsibleParty: false, ...over,
});
const row = (over: Partial<PatientRow> = {}): PatientRow => ({
  id: 7, firstName: 'Maria', lastName: 'Gillis', dateOfBirth: '3/12/1985', phone: '5550000000', address: '9 Row Rd', mrn: 'M7', inactive: false, isPatient: true, ...over,
});
const deps = (over: Partial<SearchDeps> = {}): SearchDeps => ({
  findRows: async () => ({ rows: [row()], total: 1 }),
  fetchDetails: async () => details(),
  ...over,
});

describe('searchEhrPatients', () => {
  it('searches by last name alone and returns demographics from the record', async () => {
    const r = await searchEhrPatients(q(), deps());
    expect(r.patients).toEqual([
      { id: '7', mrn: 'M7', inactive: false, isPatient: true, firstName: 'Maria', lastName: 'Gillis', dateOfBirth: '1985-03-12', email: 'm@example.com',
        phone: '5551234567', address: { line1: '1 Main St', city: 'Austin', state: 'TX', zip: '73301' } },
    ]);
    expect(r.total).toBe(1);
  });

  it('still lists a patient whose record cannot be read, from the search row', async () => {
    const r = await searchEhrPatients(q(), deps({ fetchDetails: async () => null }));
    expect(r.unreadable).toBe(1);
    expect(r.patients[0]).toMatchObject({ id: '7', dateOfBirth: '1985-03-12', phone: '5550000000', address: { line1: '9 Row Rd' }, email: '' });
  });

  it('shows the first 25 and reports the real total', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => row({ id: i + 1 }));
    const r = await searchEhrPatients(q(), deps({ findRows: async () => ({ rows, total: 80 }) }));
    expect(r.patients).toHaveLength(25);
    expect(r.total).toBe(80);
  });

  it('rejects an empty search before touching the EHR', async () => {
    let called = false;
    const d = deps({ findRows: async () => ((called = true), { rows: [], total: 0 }) });
    await expect(searchEhrPatients(q({ lastName: '  ' }), d)).rejects.toThrow(/at least one/i);
    expect(called).toBe(false);
  });
});

describe('queryProblem', () => {
  it('accepts any single detail', () => {
    for (const o of [{ lastName: 'a' }, { firstName: 'a', lastName: '' }, { phone: '5551234567', lastName: '' }, { mrn: '1', lastName: '' }, { zip: '73301', lastName: '' }])
      expect(queryProblem(q(o))).toBeNull();
  });
  it('rejects a malformed birth date', () => expect(queryProblem(q({ dateOfBirth: '3/12/1985' }))).toMatch(/YYYY-MM-DD/));
});

describe('EHR search request and answer', () => {
  it('builds the page body, with US date, formatted phone and the two checkboxes', () => {
    const b = buildSearchBody('12', q({ dateOfBirth: '1985-03-12', phone: '5551234567', includeInactive: true, includeResponsibleParty: true }));
    expect(b).toMatchObject({ HomeOffice: '12', LastName: 'gillis', DateOfBirth: '03/12/1985', PhoneNumber: '(555) 123-4567', InActive: true, IsPatient: false });
  });
  it('keeps the page office from a template but sets what we ask for', () => {
    const b = buildSearchBody('12', q(), { HomeOffice: 'PAGE', Extra: 1, LastName: 'old' });
    expect(b).toMatchObject({ HomeOffice: 'PAGE', Extra: 1, LastName: 'gillis' });
  });
  it('reads rows and the filtered total, skipping malformed ones', () => {
    const raw = { recordsFiltered: 9, data: [{ PatientId: 7, FirstName: 'Maria', LastName: 'G', DateOfBirth: '3/12/1985', Phone: '1', Address: 'a', MRN: 'M', InActive: 'No', IsPatient: false }, { FirstName: 'x', LastName: 'y' }] };
    const r = toRows(raw);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ id: 7, mrn: 'M', inactive: false, isPatient: false });
    expect(r.total).toBe(9);
  });
  it('refuses an answer without a data list', () => expect(() => toRows({ error: 'x' })).toThrow(/recognise/));
});

describe('MRN first', () => {
  it('searches by MRN alone when one is given', () => {
    const b = buildSearchBody('12', q({ mrn: ' M7 ', lastName: 'gillis', phone: '5551234567', zip: '73301', dateOfBirth: '1985-03-12' }));
    expect(b).toMatchObject({ MRN: 'M7', LastName: '', FirstName: '', DateOfBirth: '', PhoneNumber: '', ZipCode: '' });
  });
  it('keeps phone and name together when there is no MRN', () => {
    expect(buildSearchBody('12', q({ phone: '5551234567' }))).toMatchObject({ LastName: 'gillis', PhoneNumber: '(555) 123-4567' });
  });
});

describe('verifyEhrPatient', () => {
  const p = { id: '7', firstName: 'Maria', lastName: 'Gillis', dateOfBirth: '1985-03-12' };
  it('finds the same id and reports its MRN', async () => {
    let asked: PatientQuery | null = null;
    const r = await verifyEhrPatient(p, { findRows: async (x) => ((asked = x), { rows: [row({ id: 3 }), row({ id: 7 })], total: 2 }) });
    expect(r).toEqual({ found: true, mrn: 'M7' });
    expect(asked).toMatchObject({ lastName: 'Gillis', dateOfBirth: '1985-03-12', includeInactive: true });
  });
  it('says not found when the id is not among the matches', async () => {
    expect(await verifyEhrPatient(p, { findRows: async () => ({ rows: [row({ id: 3 })], total: 1 }) })).toEqual({ found: false, mrn: '' });
  });
});
