import {
  isBookInEhrRequest,
  isEhrTaskStatusRequest,
  isOpenEyefinityRequest,
  isReadEhrDayRequest,
  isSearchEhrPatientsRequest,
  type BookInEhrResponse,
  type EhrStatusResponse,
  type EhrTaskStatusResponse,
  type OpenEyefinityResponse,
  type ReadEhrDayResponse,
  type SearchEhrPatientsResponse,
} from '../src/messages';

// Runs on the Dr. Priya web app's pages only. The page asks with window.postMessage; this relays to the background,
// which asks the open Eyefinity tab. Nothing is stored here.
// Chrome match patterns ignore the port, so the exact origins allowed to ask for patient data are listed here.
const ALLOWED_ORIGINS = ['https://scheduler.drpriya.com', 'http://localhost:5173', 'http://127.0.0.1:5173'];
const FROM_PAGE = 'drpriya-web';
const FROM_EXTENSION = 'chartfill';

export default defineContentScript({
  matches: ['https://scheduler.drpriya.com/*', 'http://localhost/*', 'http://127.0.0.1/*'],
  main() {
    if (!ALLOWED_ORIGINS.includes(window.location.origin)) return;
    const post = (message: Record<string, unknown>) => window.postMessage({ source: FROM_EXTENSION, ...message }, window.location.origin);

    window.addEventListener('message', (event) => {
      // Only this page itself, never a frame inside it.
      if (event.source !== window || event.origin !== window.location.origin) return;
      const data = event.data as { source?: unknown; type?: unknown; id?: unknown; query?: unknown } | null;
      if (!data || data.source !== FROM_PAGE || typeof data.id !== 'string') return;

      if (data.type === 'PING') {
        post({ type: 'PONG', id: data.id });
        return;
      }
      if (data.type === 'STATUS') {
        browser.runtime
          .sendMessage({ type: 'EHR_STATUS' })
          .then((response: EhrStatusResponse) => post({ type: 'STATUS_RESULT', id: data.id, response }))
          .catch(() => post({ type: 'STATUS_RESULT', id: data.id, response: { ok: false, error: 'The extension did not answer.' } }));
        return;
      }
      if (data.type === 'OPEN_EYEFINITY') {
        const request = { type: 'OPEN_EYEFINITY' };
        if (!isOpenEyefinityRequest(request)) return;
        browser.runtime
          .sendMessage(request)
          .then((response: OpenEyefinityResponse) => post({ type: 'OPEN_EYEFINITY_RESULT', id: data.id, response }))
          .catch(() => post({ type: 'OPEN_EYEFINITY_RESULT', id: data.id, response: { ok: false, error: 'The extension did not answer.' } }));
        return;
      }
      if (data.type === 'READ_DAY') {
        const day = data as { date?: unknown; provider?: unknown };
        const request = { type: 'READ_EHR_DAY', date: day.date, provider: day.provider };
        if (!isReadEhrDayRequest(request)) {
          post({ type: 'READ_DAY_RESULT', id: data.id, response: { ok: false, error: 'The request was malformed.' } });
          return;
        }
        browser.runtime
          .sendMessage(request)
          .then((response: ReadEhrDayResponse) => post({ type: 'READ_DAY_RESULT', id: data.id, response }))
          .catch(() => post({ type: 'READ_DAY_RESULT', id: data.id, response: { ok: false, error: 'The extension did not answer.' } }));
        return;
      }
      if (data.type === 'BOOK') {
        const request = { type: 'BOOK_IN_EHR', id: (data as { requestId?: unknown }).requestId };
        if (!isBookInEhrRequest(request)) {
          post({ type: 'BOOK_RESULT', id: data.id, response: { ok: false, error: 'The request was malformed.' } });
          return;
        }
        browser.runtime
          .sendMessage(request)
          .then((response: BookInEhrResponse) => post({ type: 'BOOK_RESULT', id: data.id, response }))
          .catch(() => post({ type: 'BOOK_RESULT', id: data.id, response: { ok: false, error: 'The extension did not answer.' } }));
        return;
      }
      if (data.type === 'BOOK_STATUS') {
        const request = { type: 'EHR_TASK_STATUS', id: (data as { requestId?: unknown }).requestId };
        if (!isEhrTaskStatusRequest(request)) {
          post({ type: 'BOOK_STATUS_RESULT', id: data.id, response: { ok: false, error: 'The request was malformed.' } });
          return;
        }
        browser.runtime
          .sendMessage(request)
          .then((response: EhrTaskStatusResponse) => post({ type: 'BOOK_STATUS_RESULT', id: data.id, response }))
          .catch(() => post({ type: 'BOOK_STATUS_RESULT', id: data.id, response: { ok: false, error: 'The extension did not answer.' } }));
        return;
      }
      if (data.type === 'SEARCH_PATIENTS') {
        const request = { type: 'SEARCH_EHR_PATIENTS', query: data.query };
        if (!isSearchEhrPatientsRequest(request)) {
          post({ type: 'SEARCH_RESULT', id: data.id, response: { ok: false, error: 'The search was malformed.' } });
          return;
        }
        browser.runtime
          .sendMessage(request)
          .then((response: SearchEhrPatientsResponse) => post({ type: 'SEARCH_RESULT', id: data.id, response }))
          .catch(() => post({ type: 'SEARCH_RESULT', id: data.id, response: { ok: false, error: 'The extension did not answer.' } }));
      }
    });
  },
});
