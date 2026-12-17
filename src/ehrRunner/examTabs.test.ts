import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetExamTab, readExamTabs, setExamTab } from './examTabs';
import { findEyefinityTab } from './runner';

describe('exam tabs stay apart from the calendar tab', () => {
  let session: Record<string, unknown>;
  let tabs: { id: number; url: string; active: boolean; windowId: number }[];

  beforeEach(() => {
    session = {};
    tabs = [];
    vi.stubGlobal('browser', {
      storage: {
        session: {
          get: async (k: string) => ({ [k]: session[k] }),
          set: async (items: Record<string, unknown>) => void Object.assign(session, items),
        },
      },
      tabs: { query: async () => tabs },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('records, forgets by tab, and forgets by visit', async () => {
    await setExamTab('v1', 11);
    await setExamTab('v2', 12);
    expect(await readExamTabs()).toEqual({ v1: 11, v2: 12 });
    await forgetExamTab(11);
    expect(await readExamTabs()).toEqual({ v2: 12 });
    await forgetExamTab(99); // not an exam tab: nothing changes
    await setExamTab('v2', null);
    expect(await readExamTabs()).toEqual({});
  });

  it('finds the calendar tab even when an exam tab is the active one', async () => {
    tabs = [
      { id: 1, url: 'https://pm.eyefinity.com/Appointments/Calendar', active: false, windowId: 1 },
      { id: 2, url: 'https://pm.eyefinity.com/Patient/NewExam?id=37', active: true, windowId: 2 },
    ];
    await setExamTab('v1', 2);
    expect(await findEyefinityTab()).toEqual({ id: 1, windowId: 1, active: false });
  });

  it('finds no Eyefinity tab when the only one is an exam tab', async () => {
    tabs = [{ id: 2, url: 'https://pm.eyefinity.com/Patient/Exams?id=37', active: true, windowId: 2 }];
    await setExamTab('v1', 2);
    expect(await findEyefinityTab()).toBeNull();
  });
});
