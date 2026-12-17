import { call, prepare, rejectToken, SendAppointmentsError, type SendDeps } from './sendAppointments';

export interface ExamWritebackItem {
  visitId: string;
  patientName: string;
  visitDate: string;
  /** null when the visit has no Eyefinity patient id; `problem` then says why it cannot be filled. */
  externalPatientId: string | null;
  status: string;
  /** Set: this exam cannot be filled; show it instead of the fill button. */
  problem: string | null;
}

export interface ExamForm {
  visitId: string;
  externalPatientId: string;
  /** Fixed form keys -> value. An absent key has no value. */
  values: Record<string, string | boolean | string[]>;
  /** What the server could not map (e.g. an unknown code); shown to the operator. */
  problems: string[];
}

const LIST_PATH = '/api/patient-check-in/exam-writeback';
const formPath = (visitId: string) => `/api/patient-check-in/${encodeURIComponent(visitId)}/exam-form`;
const savedPath = (visitId: string) => `/api/patient-check-in/${encodeURIComponent(visitId)}/exam-saved`;

/** Finished doctor encounters waiting to be written into Eyefinity's Edit Exam page. */
export async function listExamWriteback(deps: SendDeps): Promise<ExamWritebackItem[]> {
  const target = await prepare(deps);
  const res = await call(target, LIST_PATH, deps, { method: 'GET' });
  await rejectToken(res, deps);
  if (!res.ok) throw new SendAppointmentsError(`Could not read the exams to write (HTTP ${res.status}).`);
  try {
    const body = (await res.json()) as unknown;
    return Array.isArray(body) ? (body as ExamWritebackItem[]) : [];
  } catch {
    throw new SendAppointmentsError('The service sent an unexpected answer for the exams to write.');
  }
}

/** The encounter as Edit Exam form values. */
export async function fetchExamForm(visitId: string, deps: SendDeps): Promise<ExamForm> {
  const target = await prepare(deps);
  const res = await call(target, formPath(visitId), deps, { method: 'GET' });
  await rejectToken(res, deps);
  if (res.status === 404) throw new SendAppointmentsError('The service has no finished exam for this visit. Press Refresh.');
  if (res.status === 409) {
    // ApiResults.Conflict: { statusCode, errorMessage }, e.g. not checked out yet or already saved.
    const message = await res.json().then((b: { errorMessage?: unknown } | null) => (typeof b?.errorMessage === 'string' ? b.errorMessage : ''), () => '');
    throw new SendAppointmentsError(message || 'The service will not give this exam out now (HTTP 409). Press Refresh.');
  }
  if (!res.ok) throw new SendAppointmentsError(`Could not read the exam (HTTP ${res.status}).`);
  try {
    const body = (await res.json()) as Partial<ExamForm> | null;
    if (!body || typeof body.values !== 'object' || body.values === null || typeof body.externalPatientId !== 'string' || body.externalPatientId === '') {
      throw new Error('shape');
    }
    return { visitId, externalPatientId: body.externalPatientId, values: body.values, problems: Array.isArray(body.problems) ? body.problems.map(String) : [] };
  } catch {
    throw new SendAppointmentsError('The service sent an unexpected answer for the exam.');
  }
}

/** Tells the service this exam was saved in Eyefinity, with the form values ChartFill filled when it has them. Safe to repeat. */
export async function markExamSaved(visitId: string, written: Record<string, unknown> | undefined, deps: SendDeps): Promise<void> {
  const target = await prepare(deps);
  const res = await call(target, savedPath(visitId), deps, { method: 'POST', ...(written ? { body: { written } } : {}) });
  await rejectToken(res, deps);
  if (res.status === 404) throw new SendAppointmentsError('The service no longer has this exam. Press Refresh.');
  if (!res.ok) throw new SendAppointmentsError(`The service did not accept the update (HTTP ${res.status}). Press the button again.`);
}

/** Takes the saved mark back (the exam was not really saved). */
export async function undoExamSaved(visitId: string, deps: SendDeps): Promise<void> {
  const target = await prepare(deps);
  const res = await call(target, savedPath(visitId), deps, { method: 'DELETE' });
  await rejectToken(res, deps);
  if (res.status === 404) throw new SendAppointmentsError('The service no longer has this exam. Press Refresh.');
  if (!res.ok) throw new SendAppointmentsError(`The service did not undo the update (HTTP ${res.status}). Press Undo again.`);
}
