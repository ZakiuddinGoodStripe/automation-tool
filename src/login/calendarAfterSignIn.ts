// After the extension signs Eyefinity in, Eyefinity may land on its home page. The first page that loads after that
// sign-in is sent to Appointments > Calendar, once. Only within a short window after the sign-in, so a page the desk opens
// later (a patient's chart, say) is never taken away from them.
import { isSignInPage } from './keepConnected';

export const CALENDAR_AFTER_SIGN_IN_MS = 2 * 60_000;

/**
 * `until`: when the pending "go to the calendar" ends (set as the login is handed out), or undefined when none.
 * 'wait': nothing to do yet (no pending step, or still on the sign-in page). 'clear': drop the pending step.
 * 'go': drop it and open the calendar.
 */
export function calendarAfterSignIn(url: string | undefined, until: number | undefined, now: number): 'wait' | 'clear' | 'go' {
  if (typeof until !== 'number' || !url) return 'wait';
  if (until < now) return 'clear';
  const at = new URL(url);
  if (at.origin !== 'https://pm.eyefinity.com') return 'wait';
  if (isSignInPage(url)) return 'wait'; // not signed in yet (or the password was refused)
  return at.pathname.toLowerCase().startsWith('/appointments/calendar') ? 'clear' : 'go';
}
