/**
 * Noticing that the operator saved an exam in its Eyefinity window, so they need not press "Saved in Eyefinity".
 *
 * UNVERIFIED against live Eyefinity: what the page does after "Save and Price Exam" is assumed (it leaves the
 * unsaved new-exam page, i.e. examId=0, for the saved exam). If that is wrong nothing is detected and the manual
 * "Saved in Eyefinity" button still works. A wrongly detected save is limited by the click requirement and the
 * Undo button in the panel.
 */

import { isSignInPage } from '../login/keepConnected';

/** The page counts as a Save only if the click was this recent. */
export const SAVE_CLICK_WINDOW_MS = 120_000;

/** The Edit Exam page before anything is saved: path /patient/newexam (any case), examId 0 or absent. */
export function isUnsavedExamPage(url: string | undefined): boolean {
  try {
    const u = new URL(url ?? '');
    if (u.pathname.toLowerCase() !== '/patient/newexam') return false;
    const examId = u.searchParams.get('examId');
    return examId === null || examId === '0';
  } catch {
    return false;
  }
}

/**
 * Was "Save and Price Exam" clicked lately and has the window since moved on to another Eyefinity page? The sign-in page
 * does not count: a session that timed out sends the Save there without saving anything.
 */
export function isSaveDone(o: { clickedAt: number | undefined; now: number; url: string | undefined }): boolean {
  if (o.clickedAt === undefined) return false;
  if (o.now - o.clickedAt > SAVE_CLICK_WINDOW_MS || o.now < o.clickedAt) return false;
  if (!o.url?.startsWith('https://pm.eyefinity.com/') || isSignInPage(o.url)) return false;
  return !isUnsavedExamPage(o.url);
}
