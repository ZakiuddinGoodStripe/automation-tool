import { describe, expect, it, vi } from 'vitest';
import { examUrl, fillExam, isExamPageOf, type ExamWritebackDeps } from './examWriteback';

const report = { results: [], noData: [], notBound: ['procedure2.cpt', 'pqrs.cpt'], labels: {} };

function deps(over: Partial<ExamWritebackDeps> = {}) {
  let url: string | undefined = 'https://pm.eyefinity.com/Appointments/Calendar';
  let t = 0;
  const sent: Record<string, unknown>[] = [];
  const d: ExamWritebackDeps = {
    fetchExamForm: async () => ({ visitId: 'v1', externalPatientId: '37', values: { provider: 'Bhuta, Priya', 'procedure.cpt': '92134', 'procedure3.cpt': '0509T', 'pqrs.cpt': '0014F', 'pqrs2.cpt': null as unknown as string }, problems: ['server problem'] }),
    openTab: async (_visit, u) => {
      url = u;
      return 5;
    },
    tabUrl: async () => url,
    send: async (_id, m) => {
      const msg = m as Record<string, unknown>;
      sent.push(msg);
      if (msg.type === 'DETECT_FORM') return { formType: 'examForm' };
      if (msg.type === 'PREPARE_EXAM') return { ok: true, provider: { ok: true, text: 'Dr. Priya Bhuta' }, problems: [] };
      if (msg.type === 'CAPTURE_SCHEMA') return { ok: true, request: { captureId: 'c1', keys: [] }, report: {} };
      return { ok: true, report };
    },
    sleep: async (ms) => void (t += ms),
    now: () => t,
    ...over,
  };
  return { d, sent };
}

describe('examUrl / isExamPageOf', () => {
  it('builds the Edit Exam url and recognises only that patient', () => {
    expect(examUrl('37')).toBe('https://pm.eyefinity.com/Patient/NewExam?id=37&oid=0&examId=0&return=exam');
    expect(isExamPageOf(examUrl('37'), '37')).toBe(true);
    expect(isExamPageOf(examUrl('38'), '37')).toBe(false);
    expect(isExamPageOf('https://pm.eyefinity.com/Appointments/Calendar', '37')).toBe(false);
    expect(isExamPageOf(undefined, '37')).toBe(false);
  });
});

describe('fillExam', () => {
  it('opens the page, prepares rows and the provider, fills, and never presses save', async () => {
    const { d, sent } = deps();
    const r = await fillExam(d, 'v1');
    expect(r).toMatchObject({ ok: true, problems: ['server problem'] });
    const prep = sent.find((m) => m.type === 'PREPARE_EXAM')!;
    expect(prep).toMatchObject({ provider: 'Bhuta, Priya', procedureRows: 3, pqrsRows: 1 });
    const apply = sent.find((m) => m.type === 'APPLY_FILL') as { response: { captureId: string; values: Record<string, unknown> } };
    expect(apply.response.captureId).toBe('c1');
    expect(apply.response.values.provider).toBe('Dr. Priya Bhuta');
    expect(sent.map((m) => m.type)).toEqual(['DETECT_FORM', 'PREPARE_EXAM', 'CAPTURE_SCHEMA', 'APPLY_FILL']);
    // Only rows that have a value are worth flagging when they were not found.
    expect(r.ok && r.report.notBound).toEqual(['pqrs.cpt']);
    // The values sent to the form come back, with the provider as resolved.
    expect(r.ok && r.values).toEqual(apply.response.values);
    expect(r.ok && r.values.provider).toBe('Dr. Priya Bhuta');
  });

  it('drops an unmatched provider and reports why', async () => {
    const { d, sent } = deps({
      send: async (_id, m) => {
        const t = (m as { type: string }).type;
        if (t === 'DETECT_FORM') return { formType: 'examForm' };
        if (t === 'PREPARE_EXAM') return { ok: true, provider: { ok: false, problem: 'No Provider option matches' }, problems: [] };
        if (t === 'CAPTURE_SCHEMA') return { ok: true, request: { captureId: 'c1', keys: [] }, report: {} };
        sent.push(m as Record<string, unknown>);
        return { ok: true, report };
      },
    });
    const r = await fillExam(d, 'v1');
    expect(r).toMatchObject({ ok: true, problems: ['server problem', 'No Provider option matches'] });
    expect((sent[0] as { response: { values: Record<string, unknown> } }).response.values).not.toHaveProperty('provider');
  });

  it('opens the exam in the visit\'s own window, never the calendar tab', async () => {
    const openTab = vi.fn(async () => 5);
    await fillExam(deps({ openTab }).d, 'v1');
    expect(openTab).toHaveBeenCalledWith('v1', examUrl('37'));
  });

  it('refuses when the page never opens', async () => {
    const stuck = deps({ tabUrl: async () => 'https://pm.eyefinity.com/Login' });
    expect(await fillExam(stuck.d, 'v1', 3000)).toMatchObject({ ok: false, error: expect.stringContaining('did not open') });
    expect(stuck.sent).toEqual([]);
  });

  it('turns a server error into a message', async () => {
    const r = await fillExam(deps({ fetchExamForm: async () => { throw new Error('no exam'); } }).d, 'v1');
    expect(r).toEqual({ ok: false, error: 'no exam' });
  });
});
