import type { FillReport } from '../messages';

/**
 * What each exam window was filled with, by visit: the report for the panel, and the values so the service can be told
 * what was written once the exam is saved. In session storage, so a restarted service worker still knows them and a
 * closed browser forgets them.
 */
export const EXAM_FILLS_KEY = 'examFills';
/** When "Save and Price Exam" was last clicked in an exam window, by tab id (ms since epoch). */
export const EXAM_CLICKS_KEY = 'examSaveClicks';

export interface ExamFill {
  report: FillReport;
  problems: string[];
  /** The values sent to the form, after provider resolution. Never shown in the panel. */
  values: Record<string, string | boolean | string[] | null>;
  filledAt: number;
  savedAt?: number;
  savedBy?: 'detected' | 'operator';
  /** The save was noticed but telling the service failed. */
  saveError?: string;
}

export async function readExamFills(): Promise<Record<string, ExamFill>> {
  return ((await browser.storage.session.get(EXAM_FILLS_KEY))[EXAM_FILLS_KEY] as Record<string, ExamFill> | undefined) ?? {};
}

/** Records (fill) or forgets (null) the fill of a visit. */
export async function setExamFill(visitId: string, fill: ExamFill | null): Promise<void> {
  const fills = await readExamFills();
  if (fill === null) delete fills[visitId];
  else fills[visitId] = fill;
  await browser.storage.session.set({ [EXAM_FILLS_KEY]: fills });
}

/** Changes part of a visit's fill; nothing happens when there is none. Keys set to undefined are removed. */
export async function patchExamFill(visitId: string, patch: Partial<ExamFill>): Promise<void> {
  const current = (await readExamFills())[visitId];
  if (!current) return;
  const next = { ...current, ...patch };
  for (const key of Object.keys(next) as (keyof ExamFill)[]) if (next[key] === undefined) delete next[key];
  await setExamFill(visitId, next);
}

export async function readExamClicks(): Promise<Record<string, number>> {
  return ((await browser.storage.session.get(EXAM_CLICKS_KEY))[EXAM_CLICKS_KEY] as Record<string, number> | undefined) ?? {};
}

/** Records (ms) or forgets (null) the last Save click in a tab. */
export async function setExamClick(tabId: number, clickedAt: number | null): Promise<void> {
  const clicks = await readExamClicks();
  if (clickedAt === null) delete clicks[tabId];
  else clicks[tabId] = clickedAt;
  await browser.storage.session.set({ [EXAM_CLICKS_KEY]: clicks });
}
