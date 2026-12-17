import type { ExamForm } from '../api/examWriteback';
import { rowsNeeded } from '../forms/examRows';
import type { CaptureSchemaResponse, ApplyFillResponse, DetectFormResponse, FillExamResponse, PrepareExamResponse } from '../messages';

export interface ExamWritebackDeps {
  fetchExamForm: (visitId: string) => Promise<ExamForm>;
  /**
   * Opens the page in the visit's own exam window (made on first use, reused after) and brings it forward. Never the
   * calendar tab: calendar sync, bookings and patient search keep running there.
   */
  openTab: (visitId: string, url: string) => Promise<number>;
  tabUrl: (tabId: number) => Promise<string | undefined>;
  send: (tabId: number, message: unknown) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export const examUrl = (externalPatientId: string) =>
  `https://pm.eyefinity.com/Patient/NewExam?id=${encodeURIComponent(externalPatientId)}&oid=0&examId=0&return=exam`;

/** Is this the Edit Exam page of that patient? */
export function isExamPageOf(url: string | undefined, externalPatientId: string): boolean {
  try {
    const u = new URL(url ?? '');
    return u.origin === 'https://pm.eyefinity.com' && u.pathname.toLowerCase() === '/patient/newexam' && u.searchParams.get('id') === externalPatientId;
  } catch {
    return false;
  }
}

/**
 * Fills a finished doctor encounter into the Edit Exam page: read the values, open the page in its own
 * exam window (the calendar tab is left alone), add the missing rows, fill. Never presses "Save and Price Exam"; the operator does.
 * The answer carries the values actually sent to the form, for the service once the exam is saved.
 */
export async function fillExam(deps: ExamWritebackDeps, visitId: string, waitPageMs = 30_000): Promise<FillExamResponse> {
  try {
    const form = await deps.fetchExamForm(visitId);
    const tab = { id: await deps.openTab(visitId, examUrl(form.externalPatientId)) };
    await deps.sleep(1500); // a window already on this page still answers for the old copy until it reloads
    const deadline = deps.now() + waitPageMs;
    let ready = false;
    while (deps.now() < deadline && !ready) {
      await deps.sleep(500);
      if (!isExamPageOf(await deps.tabUrl(tab.id), form.externalPatientId)) continue;
      try {
        ready = ((await deps.send(tab.id, { type: 'DETECT_FORM' })) as DetectFormResponse | undefined)?.formType === 'examForm';
      } catch {
        // the page is still loading its scripts
      }
    }
    if (!ready) return { ok: false, error: 'Eyefinity did not open the Edit Exam page (signed out, or the patient was not found). Open it yourself and try again.' };

    const values: Record<string, string | boolean | string[] | null> = { ...form.values };
    const provider = typeof values.provider === 'string' ? values.provider : undefined;
    const prep = (await deps.send(tab.id, {
      type: 'PREPARE_EXAM',
      provider,
      procedureRows: rowsNeeded(values, 'procedure'),
      pqrsRows: rowsNeeded(values, 'pqrs'),
    })) as PrepareExamResponse | undefined;
    if (!prep) return { ok: false, error: 'Reload the Eyefinity page (F5) so the extension can update it, then try again.' };
    if (!prep.ok) return { ok: false, error: prep.error };

    const problems = [...form.problems, ...prep.problems];
    if (prep.provider) {
      if (prep.provider.ok) values.provider = prep.provider.text;
      else {
        delete values.provider;
        problems.push(prep.provider.problem);
      }
    }

    const captured = (await deps.send(tab.id, { type: 'CAPTURE_SCHEMA' })) as CaptureSchemaResponse | undefined;
    if (!captured?.ok) return { ok: false, error: captured?.error ?? 'Could not read the Edit Exam form.' };
    const applied = (await deps.send(tab.id, { type: 'APPLY_FILL', response: { captureId: captured.request.captureId, values } })) as ApplyFillResponse | undefined;
    if (!applied?.ok) return { ok: false, error: applied?.error ?? 'Could not fill the Edit Exam form.' };

    // Rows nobody asked for (the unused Procedure/PQRS rows, never added) are not worth the operator's attention.
    const wanted = (key: string) => values[key] !== undefined && values[key] !== null;
    return { ok: true, report: { ...applied.report, notBound: applied.report.notBound.filter(wanted) }, problems, values };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
