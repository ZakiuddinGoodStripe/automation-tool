import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { patchExamFill, readExamClicks, readExamFills, setExamClick, setExamFill, type ExamFill } from './examFills';

const fill = (over: Partial<ExamFill> = {}): ExamFill => ({
  report: { results: [], noData: [], notBound: [], labels: {} },
  problems: [],
  values: { 'diagnosis.A': 'H52.13' },
  filledAt: 1,
  ...over,
});

describe('exam fills', () => {
  let session: Record<string, unknown>;

  beforeEach(() => {
    session = {};
    vi.stubGlobal('browser', {
      storage: {
        session: {
          get: async (k: string) => ({ [k]: session[k] }),
          set: async (items: Record<string, unknown>) => void Object.assign(session, items),
        },
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('records and forgets a fill by visit', async () => {
    expect(await readExamFills()).toEqual({});
    await setExamFill('v1', fill());
    await setExamFill('v2', fill({ filledAt: 2 }));
    expect(Object.keys(await readExamFills())).toEqual(['v1', 'v2']);
    await setExamFill('v1', null);
    expect(Object.keys(await readExamFills())).toEqual(['v2']);
  });

  it('patches a fill, removes keys set to undefined, and ignores an unknown visit', async () => {
    await setExamFill('v1', fill({ savedAt: 5, savedBy: 'detected', saveError: 'x' }));
    await patchExamFill('v1', { savedAt: undefined, savedBy: undefined, saveError: undefined });
    expect((await readExamFills()).v1).toEqual(fill());
    await patchExamFill('v1', { savedAt: 9, savedBy: 'operator' });
    expect((await readExamFills()).v1).toMatchObject({ savedAt: 9, savedBy: 'operator', values: { 'diagnosis.A': 'H52.13' } });
    await patchExamFill('nope', { savedAt: 1 });
    expect(Object.keys(await readExamFills())).toEqual(['v1']);
  });

  it('remembers Save clicks by tab', async () => {
    await setExamClick(7, 1000);
    await setExamClick(8, 2000);
    expect(await readExamClicks()).toEqual({ 7: 1000, 8: 2000 });
    await setExamClick(7, null);
    expect(await readExamClicks()).toEqual({ 8: 2000 });
  });
});
