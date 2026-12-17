import { sleep } from '../timing/sleep';
import { matchProvider } from './providerMatch';
import type { PrepareExamResponse } from '../messages';
import { MAX_PQRS_ROWS, MAX_PROCEDURE_ROWS } from './examForm.config';

/** How many rows of a kind the values need: the highest numbered key (`procedure3.cpt`) that holds a value. */
export function rowsNeeded(values: Record<string, unknown>, kind: 'procedure' | 'pqrs'): number {
  const max = kind === 'procedure' ? MAX_PROCEDURE_ROWS : MAX_PQRS_ROWS;
  let need = 0;
  for (const [key, value] of Object.entries(values)) {
    const m = new RegExp(`^${kind}(\\d*)\\.`).exec(key);
    if (!m || value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) continue;
    need = Math.max(need, m[1] === '' ? 1 : Number(m[1]));
  }
  return Math.min(need, max);
}

const BUTTON = { procedure: '#btnMoreProcedure', pqrs: '#btnMorePqrs' } as const;
const LABEL = { procedure: '+ Procedure', pqrs: '+ PQRS' } as const;

/**
 * Clicks "+ Procedure" / "+ PQRS" until the page has `want` rows of that kind. Only adds what is missing; never removes.
 * Returns a problem text when the rows could not be added.
 */
export async function ensureRows(doc: Document, kind: 'procedure' | 'pqrs', want: number, waitMs = 3000): Promise<string | null> {
  const count = () => doc.querySelectorAll(`tr[data-row-type="${kind}"]`).length;
  while (count() < want) {
    const before = count();
    const button = doc.querySelector<HTMLButtonElement>(BUTTON[kind]);
    if (!button || button.disabled) return `Could not add the ${LABEL[kind]} row (${before} of ${want} exist). Add it yourself and fill the rest by hand.`;
    button.click();
    const deadline = Date.now() + waitMs;
    while (count() === before && Date.now() < deadline) await sleep(50);
    if (count() === before) return `Eyefinity did not add a ${LABEL[kind]} row (${before} of ${want} exist). Add it yourself and fill the rest by hand.`;
  }
  return null;
}

/**
 * Gets the Edit Exam page ready for a fill: waits until the Provider list has loaded, adds the Procedure/PQRS rows the
 * values need, and resolves the provider name to the one matching option's text.
 */
export async function prepareExam(
  doc: Document,
  req: { provider?: string; procedureRows: number; pqrsRows: number },
  waitMs = 10_000,
): Promise<PrepareExamResponse> {
  const select = () => doc.querySelector<HTMLSelectElement>('#provider');
  const deadline = Date.now() + waitMs;
  while ((select()?.options.length ?? 0) < 2 && Date.now() < deadline) await sleep(100);
  if ((select()?.options.length ?? 0) < 2) return { ok: false, error: 'The Edit Exam form did not finish loading in Eyefinity. Reload the page and try again.' };

  const problems: string[] = [];
  for (const kind of ['procedure', 'pqrs'] as const) {
    const problem = await ensureRows(doc, kind, kind === 'procedure' ? req.procedureRows : req.pqrsRows);
    if (problem) problems.push(problem);
  }
  const provider = req.provider
    ? matchProvider(
        Array.from(select()!.options).filter((o) => o.value !== '' && o.value !== '0').map((o) => o.text),
        req.provider,
      )
    : undefined;
  return { ok: true, provider, problems };
}
