import { describe, expect, it } from 'vitest';
import { watchSave, type SaveWatchDeps } from './saveOutcome';

/** A fake page with a clock that only moves when something sleeps. */
function page(opts: { jump?: number } = {}) {
  let t = 0;
  let sleeps = 0;
  const state = { open: true, warning: null as { items: string; schedule: HTMLElement | null } | null, validationText: false, clicks: 0 };
  const hooks: { onSleep?: (n: number) => void } = {};
  const deps: SaveWatchDeps = {
    now: () => t,
    sleep: async (ms) => {
      sleeps++;
      t += sleeps === 1 && opts.jump ? opts.jump : ms;
      hooks.onSleep?.(sleeps);
    },
    readWarning: () => state.warning,
    stillOpen: () => state.open,
    validationTextShown: () => state.validationText,
    pageErrors: () => '',
  };
  return { deps, state, hooks };
}

describe('watchSave', () => {
  it('is ok when the dialog closes', async () => {
    const p = page();
    p.hooks.onSleep = (n) => { if (n === 2) p.state.open = false; };
    expect(await watchSave(p.deps)).toEqual({ ok: true });
  });

  it('is ok when a throttled tab wakes up after the deadline and the dialog has closed', async () => {
    const p = page({ jump: 60_000 });
    p.hooks.onSleep = () => { p.state.open = false; };
    expect(await watchSave(p.deps)).toEqual({ ok: true });
  });

  it('reports a dialog that really stays open, not blocked', async () => {
    const p = page();
    const r = await watchSave(p.deps);
    expect(r).toMatchObject({ ok: false, pressed: true, error: expect.stringContaining('still open') });
    expect((r as { blocked?: boolean }).blocked).toBeUndefined();
  });

  it('blocks when the warning has no Schedule appointment button to press', async () => {
    const p = page();
    p.state.warning = { items: 'Provider unavailable', schedule: null };
    const r = await watchSave(p.deps);
    expect(r).toMatchObject({ ok: false, pressed: true, blocked: true, error: expect.stringContaining('Eyefinity warns') });
  });

  it('presses Schedule appointment on any warning, not only the missing insurance', async () => {
    const p = page();
    const schedule = { click: () => { p.state.clicks++; p.state.warning = null; p.state.open = false; } } as unknown as HTMLElement;
    p.state.warning = { items: 'Provider is not available. Appointment is outside the template.', schedule };
    expect(await watchSave(p.deps)).toEqual({ ok: true });
    expect(p.state.clicks).toBe(1);
  });

  it('waits 2 seconds after the dialog shows before pressing Schedule appointment', async () => {
    const p = page();
    let clickedAt = -1;
    const schedule = { click: () => { clickedAt = p.deps.now(); p.state.warning = null; p.state.open = false; } } as unknown as HTMLElement;
    p.state.warning = { items: 'No Insurance has been entered', schedule };
    await watchSave(p.deps);
    expect(clickedAt).toBeGreaterThanOrEqual(2000);
    expect(clickedAt).toBeLessThan(2400);
  });

  it('accepts an insurance-only warning with Schedule, once', async () => {
    const p = page();
    const schedule = { click: () => { p.state.clicks++; p.state.warning = null; p.state.open = false; } } as unknown as HTMLElement;
    p.state.warning = { items: 'No Insurance has been entered', schedule };
    expect(await watchSave(p.deps)).toEqual({ ok: true });
    expect(p.state.clicks).toBe(1);
  });

  it('presses Schedule appointment once even while the dialog stays, and leaves it to the calendar (not blocked)', async () => {
    // Eyefinity can save the visit yet keep its Appointment Validation dialog showing: the runner must still read the calendar.
    const p = page();
    const schedule = { click: () => { p.state.clicks++; } } as unknown as HTMLElement;
    p.state.warning = { items: 'No Insurance has been entered', schedule };
    p.state.validationText = true;
    const r = await watchSave(p.deps);
    expect(p.state.clicks).toBe(1);
    expect(r).toMatchObject({ ok: false, pressed: true, error: expect.stringContaining('Appointment Validation') });
    expect((r as { blocked?: boolean }).blocked).toBeUndefined();
  });

  it('blocks when the validation dialog shows but Schedule was never pressed', async () => {
    const p = page();
    p.state.validationText = true;
    const r = await watchSave(p.deps);
    expect(r).toMatchObject({ ok: false, pressed: true, blocked: true });
  });
});
