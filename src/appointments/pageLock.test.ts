import { describe, expect, it } from 'vitest';
import { createPageLock } from './pageLock';

describe('pageLock', () => {
  it('runs overlapping operations one after the other', async () => {
    const lock = createPageLock();
    const events: string[] = [];
    let release!: () => void;
    const first = lock(async () => {
      events.push('first:start');
      await new Promise<void>((r) => (release = r));
      events.push('first:end');
    });
    const second = lock(async () => void events.push('second:start'));
    await Promise.resolve();
    expect(events).toEqual(['first:start']);
    release();
    await Promise.all([first, second]);
    expect(events).toEqual(['first:start', 'first:end', 'second:start']);
  });

  it('a failed operation does not block the next', async () => {
    const lock = createPageLock();
    const failed = lock(async () => { throw new Error('boom'); });
    await expect(failed).rejects.toThrow('boom');
    await expect(lock(async () => 7)).resolves.toBe(7);
  });
});
