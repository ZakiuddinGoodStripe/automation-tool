import { afterEach, describe, expect, it, vi } from 'vitest';
import { sleep, useSleeper } from './sleep';

describe('sleep', () => {
  afterEach(() => vi.useRealTimers());

  it('by default resolves after the time has passed', async () => {
    vi.useFakeTimers();
    let done = false;
    void sleep(500).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it('goes to the installed sleeper after useSleeper', async () => {
    const fn = vi.fn(async () => undefined);
    useSleeper(fn);
    await sleep(250);
    expect(fn).toHaveBeenCalledWith(250);
  });
});
