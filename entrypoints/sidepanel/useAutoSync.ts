import { useEffect, useRef, useState } from 'react';
import type { FetchAppointmentsResponse, SendAppointmentsResponse } from '@/src/messages';
import { buildExport, toDateKey } from '@/src/appointments/appointments';
import type { Settings } from '@/src/settings/settings';
import type { Connection } from './connection';
import { readRunState, STAGES_KEY } from '@/src/ehrRunner/runState';
import { setSyncing } from './syncGate';

const EVERY_MS = 5 * 60_000;
const FIRST_MS = 3_000;
const DAYS_AHEAD = 6; // today and the next six days
const RECENT_MS = 30 * 60_000;

export type SyncStatus = { kind: 'idle' } | { kind: 'ok'; at: number } | { kind: 'failed'; text: string };

/** A booking is mid-way into Eyefinity (slot opened or filled, not yet saved) if it was touched in the last half hour. */
async function bookingInProgress(): Promise<boolean> {
  const stored = (await browser.storage.local.get(STAGES_KEY))[STAGES_KEY] as Record<string, { at: number }> | undefined;
  return Object.values(stored ?? {}).some((s) => Date.now() - s.at < RECENT_MS);
}

/**
 * Keeps the server's copy of the Eyefinity calendar current, so the web app can show which times are taken. While the
 * side panel is open and the calendar is loaded, it reads today and the next six days every few minutes and sends them
 * (the server updates a visit it already has). It waits whenever a booking is being filled, and never sends a partial read.
 */
export function useAutoSync(conn: Connection, settings: Settings): SyncStatus {
  const [status, setStatus] = useState<SyncStatus>({ kind: 'idle' });
  const connRef = useRef(conn);
  connRef.current = conn;
  const ready = conn.ready && Boolean(settings.appointmentsUrl) && conn.signedIn && conn.eyefinity === 'calendar' && conn.eyefinityTabId !== null;

  useEffect(() => {
    if (!ready) return;
    let running = false;
    let stopped = false;

    async function run() {
      const tabId = connRef.current.eyefinityTabId;
      if (running || stopped || tabId === null) return;
      running = true;
      // Say it is reading first, then look: the background runner sets its busy mark before it waits on this one,
      // so the two never read and fill at once.
      await setSyncing(true);
      try {
        const runner = await readRunState();
        if (runner.busy || runner.queue.length || runner.watching || (await bookingInProgress())) return;
        const now = new Date();
        const from = toDateKey(now);
        const to = toDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + DAYS_AHEAD));
        const read = (await browser.tabs.sendMessage(tabId, { type: 'FETCH_APPOINTMENTS', from, to })) as FetchAppointmentsResponse;
        if (!read.ok) return setStatus({ kind: 'failed', text: read.error });
        // A partial read would look like cancellations to the server, so it is not sent.
        if (read.incompleteWeeks.length > 0) return setStatus({ kind: 'failed', text: 'The calendar was not fully read. Trying again soon.' });
        const sent = (await browser.runtime.sendMessage({ type: 'SEND_APPOINTMENTS', export: buildExport(from, to, read.appointments) })) as SendAppointmentsResponse;
        setStatus(sent.ok ? { kind: 'ok', at: Date.now() } : { kind: 'failed', text: sent.error });
      } catch {
        setStatus({ kind: 'failed', text: 'Could not read the calendar. Reload Eyefinity (F5).' });
      } finally {
        running = false;
        await setSyncing(false);
      }
    }

    const first = setTimeout(() => void run(), FIRST_MS);
    const timer = setInterval(() => void run(), EVERY_MS);
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [ready]);

  return status;
}
