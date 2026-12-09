// Chrome slows setTimeout in a hidden tab (to once a second, then once a minute), and the Eyefinity tab is often hidden
// behind the web app. A context that has a better clock (the content script asks the background, whose timers are not
// throttled) installs it with useSleeper; every other context keeps plain setTimeout.
let impl: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)); // looked up per call, so fake timers still work

export function sleep(ms: number): Promise<void> {
  return impl(ms);
}

/** Replaces the wait for this JS context. */
export function useSleeper(fn: (ms: number) => Promise<void>): void {
  impl = fn;
}
