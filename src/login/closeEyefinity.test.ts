import { describe, expect, it, vi } from 'vitest';
import { isEyefinityTab } from '../ehrRunner/runner';
import { closeEyefinityWindows } from './closeEyefinity';

const EHR = 'https://pm.eyefinity.com/Appointments/Calendar';
const WEB = 'https://scheduler.drpriya.com/staff/new';

function run(tabs: { id: number; windowId: number; url?: string; pendingUrl?: string }[], remove = vi.fn(async (_id: number) => undefined)) {
  const keep = vi.fn(async (_id: number) => undefined);
  return closeEyefinityWindows({ query: async () => tabs, remove }, isEyefinityTab, keep).then(() => ({
    closed: remove.mock.calls.map((c) => c[0]),
    kept: keep.mock.calls.map((c) => c[0]),
  }));
}

describe('closeEyefinityWindows', () => {
  it('closes each window that holds only Eyefinity, one still loading too, and never the web app', async () => {
    const r = await run([
      { id: 1, windowId: 1, url: WEB },
      { id: 2, windowId: 2, url: EHR },
      { id: 3, windowId: 3, url: '', pendingUrl: EHR },
    ]);
    expect(r).toEqual({ closed: [2, 3], kept: [] });
  });

  it('keeps an Eyefinity tab that shares its window with other tabs', async () => {
    expect(await run([{ id: 1, windowId: 1, url: WEB }, { id: 2, windowId: 1, url: EHR }])).toEqual({ closed: [], kept: [2] });
  });

  it('goes on when one window is already gone', async () => {
    const remove = vi.fn(async (id: number) => {
      if (id === 2) throw new Error('No tab with id: 2');
      return undefined;
    });
    expect((await run([{ id: 2, windowId: 2, url: EHR }, { id: 3, windowId: 3, url: EHR }], remove)).closed).toEqual([2, 3]);
  });
});
