import type { PressSaveResponse } from '../messages';

/** What the Save wait needs from the page, so the decision can be tested with a fake clock. */
export interface SaveWatchDeps {
  now(): number;
  sleep(ms: number): Promise<void>;
  /** readValidationDialog(document, shown): the Appointment Validation dialog, if it shows. */
  readWarning(): { items: string; schedule: HTMLElement | null } | null;
  isInsuranceOnly(items: string): boolean;
  /** Is the form that Save was pressed on still showing? */
  stillOpen(): boolean;
  /** Does "Appointment Validation" appear anywhere on the page? */
  validationTextShown(): boolean;
  /** The page's own error messages, joined. */
  pageErrors(): string;
}

/**
 * Waits after Save was pressed until the form closes or something needs a person. Eyefinity may stop on its
 * "Appointment Validation" dialog (a visit with no insurance yet). That one warning, and only that, is accepted with
 * "Schedule appointment". Any other warning is left for a person. The appointment form is hidden while the dialog shows,
 * so the dialog is checked before the form counts as closed. Eyefinity ignores a click made while the dialog is still
 * opening (it animates in), so the click waits until the dialog has been showing for a moment. It is pressed once only: a second click while
 * the first submit is in flight could save twice.
 */
export async function watchSave(deps: SaveWatchDeps, timeoutMs = 20_000): Promise<PressSaveResponse> {
  let clicks = 0;
  let seenSince = 0;
  let scheduledSince = 0;
  let closedSince = 0;
  const end = deps.now() + timeoutMs;
  while (deps.now() < end) {
    const warning = deps.readWarning();
    if (warning) {
      closedSince = 0;
      scheduledSince = 0;
      seenSince ||= deps.now();
      if (!deps.isInsuranceOnly(warning.items) || !warning.schedule) {
        return { ok: false, pressed: true, blocked: true, error: `Eyefinity warns: ${warning.items}. Review it in Eyefinity and choose yourself.` };
      }
      if (deps.now() - seenSince >= 700 && clicks < 1) {
        clicks++;
        warning.schedule.click();
      }
    } else if (!deps.stillOpen()) {
      closedSince ||= deps.now();
      if (deps.now() - closedSince > 800) return { ok: true }; // the pause lets a validation dialog appear
    } else if (clicks > 0) {
      // Schedule was pressed and its dialog is gone. Eyefinity can leave an empty Add Appointment shell open after that,
      // although the visit is saved: that is not a failure. The calendar check that follows confirms the visit.
      scheduledSince ||= deps.now();
      if (deps.now() - scheduledSince > 1500) return { ok: true };
    } else {
      closedSince = 0;
    }
    await deps.sleep(200);
  }
  // A hidden tab can wake this loop long after the deadline, with the form already closed and the visit saved: look once
  // more before calling that a failure.
  if (!deps.readWarning() && !deps.stillOpen()) return { ok: true };
  if (deps.validationTextShown()) {
    return {
      ok: false,
      pressed: true,
      // After Schedule appointment was pressed, Eyefinity may have saved the visit yet left its dialog showing: not
      // blocked, so the runner reads the calendar and only stops if the visit is not there.
      ...(clicks === 0 && { blocked: true }),
      error: `Eyefinity is still showing its Appointment Validation dialog after ChartFill pressed Schedule appointment ${clicks} time${clicks === 1 ? '' : 's'}. Press it yourself.`,
    };
  }
  const why = deps.pageErrors();
  return {
    ok: false,
    pressed: true,
    error: `Save was pressed but the form is still open${why ? `: ${why}` : ''}. Fix it in Eyefinity and click Save yourself.`,
  };
}
