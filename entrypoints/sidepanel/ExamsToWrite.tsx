import { useEffect, useState } from 'react';
import type { ExamWritebackItem } from '@/src/api/examWriteback';
import type {
  ExamFillStatusResponse,
  FetchExamWritebackResponse,
  FillExamResponse,
  FillReport,
  MarkExamSavedResponse,
  UndoExamSavedResponse,
} from '@/src/messages';
import { FieldReport } from './ResultRow';
import { Icon } from './ui';

const titleCase = (n: string) => n.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
const friendly = (err: unknown) => (err instanceof Error ? err.message : String(err));

type Filled = { report: FillReport; problems: string[]; savedAt?: number; saveError?: string };

/**
 * Finished doctor exams waiting to be written into Eyefinity. "Fill exam in Eyefinity" opens the Edit Exam page in a window
 * of its own and fills it; the operator reviews and presses "Save and Price Exam" there themselves. ChartFill notices the
 * save; if it does not, "Saved in Eyefinity" tells the service. What was filled is kept by the background, so it is
 * restored when the panel is reopened.
 */

/** No answer at all: this panel is newer than the extension's background (updated on disk, not reloaded yet). */
const STALE = 'ChartFill was updated but not reloaded. Reload it in chrome://extensions, then press F5 on the Eyefinity tab.';
const STATUS_POLL_MS = 5_000;
export default function ExamsToWrite() {
  const [items, setItems] = useState<ExamWritebackItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [filled, setFilled] = useState<Record<string, Filled>>({});
  const [failed, setFailed] = useState<Record<string, string>>({});

  /** What the background remembers of these visits' fills; a visit it knows nothing about is left as it is. */
  async function restore(visitIds: string[]) {
    const states = await Promise.all(
      visitIds.map(async (visitId) => {
        try {
          const res = (await browser.runtime.sendMessage({ type: 'EXAM_FILL_STATUS', visitId })) as ExamFillStatusResponse | undefined;
          return res?.ok && res.state ? ([visitId, res.state] as const) : null;
        } catch {
          return null;
        }
      }),
    );
    const found = states.filter((s): s is NonNullable<typeof s> => s !== null);
    if (found.length > 0) setFilled((f) => ({ ...f, ...Object.fromEntries(found) }));
  }

  async function load() {
    try {
      const res = (await browser.runtime.sendMessage({ type: 'FETCH_EXAM_WRITEBACK' })) as FetchExamWritebackResponse | undefined;
      if (!res) setError(STALE);
      else if (res.ok) {
        setItems(res.items);
        setError(null);
        void restore(res.items.filter((i) => !i.problem).map((i) => i.visitId));
      } else setError(res.error);
    } catch (err) {
      setError(friendly(err));
    }
  }

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (!working) void load();
    }, 60_000);
    return () => clearInterval(timer);
  }, [working]);

  // While an exam is filled but not saved, ask every few seconds whether ChartFill noticed the save.
  const waiting = Object.keys(filled).filter((id) => filled[id]!.savedAt === undefined).join(',');
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void restore(waiting.split(',')), STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [waiting]);

  async function fill(item: ExamWritebackItem) {
    setWorking(item.visitId);
    setFailed(({ [item.visitId]: _gone, ...rest }) => rest);
    try {
      const res = (await browser.runtime.sendMessage({ type: 'FILL_EXAM', visitId: item.visitId })) as FillExamResponse | undefined;
      if (!res) setFailed((f) => ({ ...f, [item.visitId]: STALE }));
      else if (res.ok) setFilled((f) => ({ ...f, [item.visitId]: { report: res.report, problems: res.problems } }));
      else setFailed((f) => ({ ...f, [item.visitId]: res.error }));
    } catch (err) {
      setFailed((f) => ({ ...f, [item.visitId]: friendly(err) }));
    } finally {
      setWorking(null);
    }
  }

  async function markSaved(item: ExamWritebackItem) {
    setWorking(item.visitId);
    setFailed(({ [item.visitId]: _gone, ...rest }) => rest);
    try {
      const res = (await browser.runtime.sendMessage({ type: 'MARK_EXAM_SAVED', visitId: item.visitId })) as MarkExamSavedResponse | undefined;
      if (!res) setFailed((f) => ({ ...f, [item.visitId]: STALE }));
      else if (res.ok) setFilled((f) => (f[item.visitId] ? { ...f, [item.visitId]: { ...f[item.visitId]!, savedAt: Date.now(), saveError: undefined } } : f));
      else setFailed((f) => ({ ...f, [item.visitId]: res.error }));
    } catch (err) {
      setFailed((f) => ({ ...f, [item.visitId]: friendly(err) }));
    } finally {
      setWorking(null);
    }
  }

  async function undo(item: ExamWritebackItem) {
    setWorking(item.visitId);
    setFailed(({ [item.visitId]: _gone, ...rest }) => rest);
    try {
      const res = (await browser.runtime.sendMessage({ type: 'UNDO_EXAM_SAVED', visitId: item.visitId })) as UndoExamSavedResponse | undefined;
      if (!res) setFailed((f) => ({ ...f, [item.visitId]: STALE }));
      else if (res.ok) setFilled((f) => (f[item.visitId] ? { ...f, [item.visitId]: { ...f[item.visitId]!, savedAt: undefined, saveError: undefined } } : f));
      else setFailed((f) => ({ ...f, [item.visitId]: res.error }));
    } catch (err) {
      setFailed((f) => ({ ...f, [item.visitId]: friendly(err) }));
    } finally {
      setWorking(null);
    }
  }

  if (!error && (!items || items.length === 0)) return null;
  return (
    <section className="pending-day" aria-label="Exams to write">
      <h2 className="daylabel">Exams to write</h2>
      {error && (
        <div className="err-box" role="alert">
          <span>{error}</span>
          <button className="secondary" onClick={() => void load()}>Try again</button>
        </div>
      )}
      {items?.map((item) => {
        const done = filled[item.visitId];
        const saved = done?.savedAt !== undefined;
        const problem = failed[item.visitId];
        const busy = working === item.visitId;
        return (
          <div key={item.visitId} className="card">
            <div className="name">{titleCase(item.patientName)}</div>
            <div className="what">Visit {item.visitDate}</div>
            {item.problem ? (
              <p className="error" role="alert">
                <Icon name="alert" size={18} />
                {item.problem}
              </p>
            ) : (
              <div className="row">
                {saved ? (
                  <button disabled={working !== null} onClick={() => void undo(item)}>Undo</button>
                ) : (
                  <>
                    <button className="primary" disabled={working !== null} onClick={() => void fill(item)}>{done ? 'Fill again' : 'Fill exam in Eyefinity'}</button>
                    {done && <button disabled={working !== null} onClick={() => void markSaved(item)}>Saved in Eyefinity</button>}
                  </>
                )}
              </div>
            )}
            {busy && (
              <p className="busy-step" aria-live="polite">
                <span className="spinner" aria-hidden="true" />
                Working in Eyefinity…
              </p>
            )}
            {problem && (
              <p className="error" role="alert">
                <Icon name="alert" size={18} />
                {problem}
              </p>
            )}
            {done && !item.problem && (
              <>
                {saved && <p className="hint">Saved in Eyefinity.</p>}
                {done.saveError && (
                  <p className="error" role="alert">
                    <Icon name="alert" size={18} />
                    ChartFill noticed the save but could not tell the service: {done.saveError} Press "Saved in Eyefinity" to try again.
                  </p>
                )}
                {done.problems.length > 0 && (
                  <div className="warn-text" role="alert">
                    <Icon name="alert" size={18} />
                    <div>
                      <strong>Check these in Eyefinity.</strong>
                      <ul>{done.problems.map((p) => <li key={p}>{p}</li>)}</ul>
                    </div>
                  </div>
                )}
                <FieldReport report={done.report} />
                {!saved && (
                  <p className="hint">Review the exam in its Eyefinity window and press "Save and Price Exam". ChartFill notices the save; if it does not, press "Saved in Eyefinity".</p>
                )}
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
