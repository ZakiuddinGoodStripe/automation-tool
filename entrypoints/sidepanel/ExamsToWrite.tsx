import { useEffect, useState } from 'react';
import type { ExamWritebackItem } from '@/src/api/examWriteback';
import type { FetchExamWritebackResponse, FillExamResponse, FillReport, MarkExamSavedResponse } from '@/src/messages';
import { FieldReport } from './ResultRow';
import { Icon } from './ui';

const titleCase = (n: string) => n.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
const friendly = (err: unknown) => (err instanceof Error ? err.message : String(err));

type Filled = { report: FillReport; problems: string[] };

/**
 * Finished doctor exams waiting to be written into Eyefinity. "Open exam and fill" opens the Edit Exam page in the operator's
 * Eyefinity tab and fills it; the operator reviews and presses "Save and Price Exam" there themselves, then "Mark as saved".
 */

/** No answer at all: this panel is newer than the extension's background (updated on disk, not reloaded yet). */
const STALE = 'ChartFill was updated but not reloaded. Reload it in chrome://extensions, then press F5 on the Eyefinity tab.';
export default function ExamsToWrite() {
  const [items, setItems] = useState<ExamWritebackItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [filled, setFilled] = useState<Record<string, Filled>>({});
  const [failed, setFailed] = useState<Record<string, string>>({});

  async function load() {
    try {
      const res = (await browser.runtime.sendMessage({ type: 'FETCH_EXAM_WRITEBACK' })) as FetchExamWritebackResponse | undefined;
      if (!res) setError(STALE);
      else if (res.ok) {
        setItems(res.items);
        setError(null);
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
    try {
      const res = (await browser.runtime.sendMessage({ type: 'MARK_EXAM_SAVED', visitId: item.visitId })) as MarkExamSavedResponse | undefined;
      if (!res) setFailed((f) => ({ ...f, [item.visitId]: STALE }));
      else if (res.ok) {
        setItems((list) => list?.filter((i) => i.visitId !== item.visitId) ?? null);
        setFilled(({ [item.visitId]: _gone, ...rest }) => rest);
      } else setFailed((f) => ({ ...f, [item.visitId]: res.error }));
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
        const problem = failed[item.visitId];
        const busy = working === item.visitId;
        return (
          <div key={item.visitId} className="card">
            <div className="name">{titleCase(item.patientName)}</div>
            <div className="what">Visit {item.visitDate}</div>
            <div className="row">
              <button className="primary" disabled={working !== null} onClick={() => void fill(item)}>{done ? 'Fill again' : 'Open exam and fill'}</button>
              {done && <button disabled={working !== null} onClick={() => void markSaved(item)}>Mark as saved</button>}
            </div>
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
            {done && (
              <>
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
                <p className="hint">Review the exam in Eyefinity and press "Save and Price Exam" yourself. ChartFill never presses it. Then press "Mark as saved".</p>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
