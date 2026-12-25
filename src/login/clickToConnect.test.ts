import { afterEach, describe, expect, it, vi } from 'vitest';
import { reviveEyefinityTab } from './clickToConnect';

afterEach(() => vi.useRealTimers());

async function run(askStatus: () => Promise<{ ok: boolean } | undefined>) {
  const loadCalendar = vi.fn(async () => undefined);
  await reviveEyefinityTab(4, { askStatus, loadCalendar });
  return loadCalendar;
}

describe('reviveEyefinityTab', () => {
  it('loads the calendar when the page says it is not signed in (sign-in page, "successfully logged out")', async () => {
    expect(await run(async () => ({ ok: false }))).toHaveBeenCalledWith(4);
  });

  it('loads the calendar when nothing in the page answers', async () => {
    expect(await run(async () => undefined)).toHaveBeenCalledTimes(1);
    expect(await run(async () => { throw new Error('Receiving end does not exist.'); })).toHaveBeenCalledTimes(1);
  });

  it('leaves a signed-in page alone', async () => {
    expect(await run(async () => ({ ok: true }))).not.toHaveBeenCalled();
  });

  it('leaves a page too busy to answer alone', async () => {
    vi.useFakeTimers();
    const done = run(() => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await done).not.toHaveBeenCalled();
  });
});
