import { describe, expect, it, vi } from 'vitest';
import { isReadPatientRequest } from '../messages';
import { createPatientReader } from './readPatient';
import type { Chart } from './chart';

const chart = {
  firstName: 'Ann', lastName: 'Lee', birthSex: 'female', phoneType: 'home', referredBy: '', language: 'English', preferredContact: null, choices: {},
} as unknown as Chart;

function fake(opts: { url?: string; chart?: Chart | null; fails?: boolean } = {}) {
  let clock = 0;
  return {
    openTab: vi.fn(async () => {
      if (opts.fails) throw new Error('no window');
      return 5;
    }),
    closeTab: vi.fn(async () => undefined),
    tabUrl: vi.fn(async () => opts.url ?? 'https://pm.eyefinity.com/Patient/Demographics?id=7'),
    readChart: vi.fn(async () => (opts.chart === undefined ? chart : opts.chart)),
    sleep: async (ms: number) => void (clock += ms),
    now: () => clock,
  };
}

describe('READ_PATIENT', () => {
  it('takes digits only', () => {
    expect(isReadPatientRequest({ type: 'READ_PATIENT', patientId: '123' })).toBe(true);
    for (const patientId of ['', '1&x=2', 'abc', 123, undefined]) expect(isReadPatientRequest({ type: 'READ_PATIENT', patientId })).toBe(false);
  });

  it('returns the details and closes the window; two at once share it', async () => {
    const deps = fake();
    const read = createPatientReader(deps);
    const [a, b] = await Promise.all([read('7'), read('7')]);
    expect(a).toEqual({ ok: true, details: { birthSex: 'female', phoneType: 'home', referredBy: '', language: 'English', preferredContact: null } });
    expect(b).toBe(a);
    expect(deps.openTab).toHaveBeenCalledTimes(1);
    expect(deps.closeTab).toHaveBeenCalledWith(5);
    await read('7');
    expect(deps.openTab).toHaveBeenCalledTimes(2);
  });

  it('says why, and still closes the window, when signed out or not loaded', async () => {
    for (const opts of [{ url: 'https://pm.eyefinity.com/Login' }, { chart: null }]) {
      const deps = fake(opts);
      expect(await createPatientReader(deps)('7')).toMatchObject({ ok: false, error: expect.any(String) });
      expect(deps.closeTab).toHaveBeenCalledWith(5);
    }
    expect(await createPatientReader(fake({ fails: true }))('7')).toMatchObject({ ok: false });
  });
});
