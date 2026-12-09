/**
 * Runs page operations one at a time. Reading a day moves the calendar to another week and back, so it must not
 * overlap a slot or visit being opened. A failed operation does not block the next.
 */
export function createPageLock() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  };
}
