import {
  isBookInEhrRequest,
  isSyncCalendarNowRequest,
  isFillExamRequest,
  isMarkExamSavedRequest,
  isExamFillStatusRequest,
  isUndoExamSavedRequest,
  isEhrTaskStatusRequest,
  isLinkSessionRequest,
  isLinkStatusRequest,
  isUnlinkSessionRequest,
  isOpenEyefinityRequest,
  isReadEhrDayRequest,
  isReadPatientRequest,
  type ReadPatientResponse,
  isSearchEhrPatientsRequest,
  type BookInEhrResponse,
  type SyncCalendarNowResponse,
  type FillExamResponse,
  type MarkExamSavedResponse,
  type ExamFillStatusResponse,
  type UndoExamSavedResponse,
  type EhrStatusResponse,
  type EhrTaskStatusResponse,
  type LinkSessionResponse,
  type LinkStatusResponse,
  type UnlinkSessionResponse,
  type OpenEyefinityResponse,
  type ReadEhrDayResponse,
  type SearchEhrPatientsResponse,
} from '../src/messages';
import { isAllowedWebappOrigin, LOCAL_WEBAPP } from '../src/webappOrigin';

// Runs on the Dr. Priya web app's pages only. The page asks with window.postMessage; this relays to the background,
// which asks the open Eyefinity tab. Nothing is stored here.
// Chrome match patterns ignore the port, so the exact origins allowed to ask for patient data are checked here.
const FROM_PAGE = 'drpriya-web';
const FROM_EXTENSION = 'chartfill';

export default defineContentScript({
  matches: ['https://scheduler.drpriya.com/*', ...(LOCAL_WEBAPP ? ['http://localhost/*', 'http://127.0.0.1/*'] : [])],
  main() {
    if (!isAllowedWebappOrigin(window.location.origin, import.meta.env.DEV)) return;
    // Only the newest copy in the page answers: after an update the background injects a fresh copy into open pages
    // (background.ts), and the old one, cut off from the extension, then stays silent.
    const me = crypto.randomUUID();
    document.documentElement.dataset.chartfillBridge = me;
    browser.runtime.sendMessage({ type: 'WEBAPP_TAB' }).catch(() => undefined); // lets the panel's Connect find this tab
    // After ChartFill is reloaded or updated, this copy stays in the open page but can no longer reach the extension.
    const noAnswer = () => (browser.runtime?.id ? 'The extension did not answer.' : 'ChartFill was updated. Refresh this page (F5).');
    const post = (message: Record<string, unknown>) => window.postMessage({ source: FROM_EXTENSION, ...message }, window.location.origin);

    window.addEventListener('message', (event) => {
      // Only this page itself, never a frame inside it.
      if (event.source !== window || event.origin !== window.location.origin) return;
      if (document.documentElement.dataset.chartfillBridge !== me) return; // a newer copy answers instead
      const data = event.data as { source?: unknown; type?: unknown; id?: unknown; query?: unknown; token?: unknown } | null;
      if (!data || data.source !== FROM_PAGE || typeof data.id !== 'string') return;

      if (data.type === 'PING') {
        post({ type: 'PONG', id: data.id });
        return;
      }
      if (data.type === 'STATUS') {
        browser.runtime
          .sendMessage({ type: 'EHR_STATUS' })
          .then((response: EhrStatusResponse) => post({ type: 'STATUS_RESULT', id: data.id, response }))
          .catch(() => post({ type: 'STATUS_RESULT', id: data.id, response: { ok: false, error: noAnswer() } }));
        return;
      }
      if (data.type === 'LINK_STATUS') {
        const request = { type: 'LINK_STATUS' };
        if (!isLinkStatusRequest(request)) return;
        browser.runtime
          .sendMessage(request)
          .then((response: LinkStatusResponse) => post({ type: 'LINK_STATUS_RESULT', id: data.id, response }))
          .catch(() => post({ type: 'LINK_STATUS_RESULT', id: data.id, response: { ok: false, error: noAnswer() } }));
        return;
      }
      if (data.type === 'LINK') {
        const request = { type: 'LINK_SESSION', token: data.token };
        if (!isLinkSessionRequest(request)) {
          post({ type: 'LINK_RESULT', id: data.id, response: { ok: false, error: 'The request was malformed.' } });
          return;
        }
        browser.runtime
          .sendMessage(request)
          .then((response: LinkSessionResponse) => post({ type: 'LINK_RESULT', id: data.id, response }))
          .catch(() => post({ type: 'LINK_RESULT', id: data.id, response: { ok: false, error: noAnswer() } }));
        return;
      }
      if (data.type === 'UNLINK') {
        const request = { type: 'UNLINK_SESSION' };
        if (!isUnlinkSessionRequest(request)) return;
        browser.runtime
          .sendMessage(request)
          .then((response: UnlinkSessionResponse) => post({ type: 'UNLINK_RESULT', id: data.id, response }))
          .catch(() => post({ type: 'UNLINK_RESULT', id: data.id, response: { ok: false, error: noAnswer() } }));
        return;
      }
      if (data.type === 'OPEN_EYEFINITY') {
        const request = { type: 'OPEN_EYEFINITY' };
        if (!isOpenEyefinityRequest(request)) return;
        browser.runtime
          .sendMessage(request)
          .then((response: OpenEyefinityResponse) => post({ type: 'OPEN_EYEFINITY_RESULT', id: data.id, response }))
          .catch(() => post({ type: 'OPEN_EYEFINITY_RESULT', id: data.id, response: { ok: false, error: noAnswer() } }));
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
          .catch(() => post({ type: 'READ_DAY_RESULT', id: data.id, response: { ok: false, error: noAnswer() } }));
        return;
      }
      if (data.type === 'READ_PATIENT') {
        const request = { type: 'READ_PATIENT', patientId: (data as { patientId?: unknown }).patientId };
        if (!isReadPatientRequest(request)) {
          post({ type: 'READ_PATIENT_RESULT', id: data.id, response: { ok: false, error: 'The request was malformed.' } });
          return;
        }
        browser.runtime
          .sendMessage(request)
          .then((response: ReadPatientResponse) => post({ type: 'READ_PATIENT_RESULT', id: data.id, response }))
          .catch(() => post({ type: 'READ_PATIENT_RESULT', id: data.id, response: { ok: false, error: noAnswer() } }));
        return;
      }
      // What the extension remembers of a visit's exam fill, and taking the saved mark back.
      if (data.type === 'EXAM_STATUS' || data.type === 'UNDO_EXAM_SAVED') {
        const visitId = (data as { visitId?: unknown }).visitId;
        const id = typeof visitId === 'number' ? String(visitId) : visitId;
        const status = data.type === 'EXAM_STATUS';
        const request = { type: status ? 'EXAM_FILL_STATUS' : 'UNDO_EXAM_SAVED', visitId: id };
        const result = `${data.type}_RESULT`;
        if (!(status ? isExamFillStatusRequest(request) : isUndoExamSavedRequest(request))) {
          post({ type: result, id: data.id, response: { ok: false, error: 'The request was malformed.' } });
          return;
        }
        browser.runtime
          .sendMessage(request)
          .then((response: ExamFillStatusResponse | UndoExamSavedResponse) => post({ type: result, id: data.id, response }))
          .catch(() => post({ type: result, id: data.id, response: { ok: false, error: noAnswer() } }));
        return;
      }
      // A finished visit's exam into Eyefinity: fill it in a window of its own, then (once saved) mark it.
      if (data.type === 'FILL_EXAM' || data.type === 'MARK_EXAM_SAVED') {
        const visitId = (data as { visitId?: unknown }).visitId;
        const request = { type: data.type, visitId: typeof visitId === 'number' ? String(visitId) : visitId };
        const result = `${data.type}_RESULT`;
        if (!(data.type === 'FILL_EXAM' ? isFillExamRequest(request) : isMarkExamSavedRequest(request))) {
          post({ type: result, id: data.id, response: { ok: false, error: 'The request was malformed.' } });
          return;
        }
        browser.runtime
          .sendMessage(request)
          .then((response: FillExamResponse | MarkExamSavedResponse) => post({ type: result, id: data.id, response }))
          .catch(() => post({ type: result, id: data.id, response: { ok: false, error: noAnswer() } }));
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
          .catch(() => post({ type: 'BOOK_RESULT', id: data.id, response: { ok: false, error: noAnswer() } }));
        return;
      }
      // The web app's Refresh: sync the calendar now; the answer comes when the sync is over.
      if (data.type === 'SYNC') {
        const request = { type: 'SYNC_CALENDAR_NOW', wait: true };
        if (!isSyncCalendarNowRequest(request)) return;
        browser.runtime
          .sendMessage(request)
          .then((response: SyncCalendarNowResponse) => post({ type: 'SYNC_RESULT', id: data.id, response }))
          .catch(() => post({ type: 'SYNC_RESULT', id: data.id, response: { ok: false, error: noAnswer() } }));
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
          .catch(() => post({ type: 'BOOK_STATUS_RESULT', id: data.id, response: { ok: false, error: noAnswer() } }));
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
          .catch(() => post({ type: 'SEARCH_RESULT', id: data.id, response: { ok: false, error: noAnswer() } }));
      }
    });
  },
});
