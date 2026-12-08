import { describe, expect, it, vi } from 'vitest';
import { acceptWebappTab, addWebappTab, connectViaWebapp } from './connectWebapp';

function make(ids: number[], gone: number[] = []) {
  let stored = ids;
  const reloadAndFocus = vi.fn(async (id: number) => {
    if (gone.includes(id)) throw new Error('No tab with id');
  });
  return { deps: { readIds: async () => [...stored], writeIds: async (n: number[]) => void (stored = n), reloadAndFocus }, reloadAndFocus, stored: () => stored };
}

describe('connectViaWebapp', () => {
  it('reloads and focuses the latest remembered tab', async () => {
    const m = make([4, 7]);
    expect(await connectViaWebapp(m.deps)).toBe('reloaded');
    expect(m.reloadAndFocus).toHaveBeenCalledTimes(1);
    expect(m.reloadAndFocus).toHaveBeenCalledWith(7);
  });

  it('drops a closed tab and tries the next', async () => {
    const m = make([4, 7], [7]);
    expect(await connectViaWebapp(m.deps)).toBe('reloaded');
    expect(m.reloadAndFocus).toHaveBeenLastCalledWith(4);
    expect(m.stored()).toEqual([4]);
  });

  it('reports not-found when none is left', async () => {
    expect(await connectViaWebapp(make([]).deps)).toBe('not-found');
    const m = make([4], [4]);
    expect(await connectViaWebapp(m.deps)).toBe('not-found');
    expect(m.stored()).toEqual([]);
  });
});

describe('acceptWebappTab', () => {
  it('accepts a tab on an allowed web-app origin only', () => {
    expect(acceptWebappTab({ tab: { id: 3 }, url: 'https://scheduler.drpriya.com/staff' }, false)).toBe(3);
    expect(acceptWebappTab({ tab: { id: 3 }, url: 'https://scheduler.drpriya.com.evil.example/' }, false)).toBeNull();
    expect(acceptWebappTab({ tab: { id: 3 }, url: 'http://localhost:3000/' }, false)).toBeNull();
    expect(acceptWebappTab({ tab: { id: 3 }, url: 'http://localhost:3000/' }, true)).toBe(3);
    expect(acceptWebappTab({ url: 'https://scheduler.drpriya.com/' }, false)).toBeNull(); // not from a tab
    expect(acceptWebappTab({ tab: { id: 3 }, url: 'nope' }, false)).toBeNull();
  });
});

describe('addWebappTab', () => {
  it('keeps the newest last, without duplicates', () => {
    expect(addWebappTab([1, 2], 1)).toEqual([2, 1]);
    expect(addWebappTab([], 5)).toEqual([5]);
  });
});
