import { useEffect, useState } from 'react';
import { DEFAULT_SETTINGS, type Settings } from '@/src/settings/settings';
import { loadSettings } from '@/src/settings/settingsStore';
import AppointmentsView from './AppointmentsView';
import PendingView from './PendingView';
import { BrandMark } from './BrandMark';
import AppointmentsSettings from './AppointmentsSettings';
import { connectWebapp, showEyefinity, useConnection, type Connection } from './connection';
import { EMPTY_RUN_STATE, readRunState, RUN_STATE_KEY, SYNC_JOB, isSyncJob, type RunState } from '@/src/ehrRunner/runState';
import { Icon } from './ui';
import './App.css';

// The front desk's two jobs, then setup. "Eyefinity tasks" (the desk's bookings, moves and cancels to carry into
// Eyefinity) opens first; "Appointments" reads the Eyefinity calendar and sends it to the server.
type Tab = 'pending' | 'appointments' | 'settings';
const TAB_LABEL: Record<Tab, string> = { pending: 'Eyefinity tasks', appointments: 'Appointments', settings: 'Settings' };

function App() {
  const [tab, setTab] = useState<Tab>('pending');
  // How many tasks wait, kept from the last load so the tab shows it from anywhere.
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const conn = useConnection(settings);
  // The background syncs the calendar; the panel only shows how the last one went.
  const [sync, setSync] = useState<SyncView>({ lastSync: null, syncWait: null, syncing: false });
  useEffect(() => {
    const pick = (r: RunState): SyncView => ({ lastSync: r.lastSync, lastWideSync: r.lastWideSync, syncWait: r.syncWait, syncing: isSyncJob(r.busy?.id) || r.queue.includes(SYNC_JOB) });
    void readRunState().then((r) => setSync(pick(r)));
    const onChange = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'session' && changes[RUN_STATE_KEY]) setSync(pick({ ...EMPTY_RUN_STATE, ...(changes[RUN_STATE_KEY].newValue as RunState | undefined) }));
    };
    browser.storage.onChanged.addListener(onChange);
    return () => browser.storage.onChanged.removeListener(onChange);
  }, []);

  useEffect(() => {
    loadSettings().then((s) => setSettings(s)).catch(() => undefined);
  }, []);

  return (
    <main className="popup">
      <header className="head">
        <BrandMark size={28} title="Dr. Priya" />
        <div>
          <h1>ChartFill</h1>
          <ConnectionLine conn={conn} sync={sync} />
        </div>
      </header>

      <nav className="tabs" aria-label="Sections">
        {(['pending', 'appointments', 'settings'] as const).map((t) => (
          <button key={t} aria-current={tab === t ? 'page' : undefined} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {TAB_LABEL[t]}
            {t === 'pending' && !!pendingCount && (
              <span className="count num">
                {pendingCount}
                <span className="sr"> waiting</span>
              </span>
            )}
          </button>
        ))}
      </nav>

      {tab === 'pending' && <PendingView settings={settings} conn={conn} onCount={setPendingCount} onSettings={() => setTab('settings')} />}

      {tab === 'appointments' && <AppointmentsView settings={settings} />}

      {tab === 'settings' && (
        <>
          <AppointmentsSettings key={`appointments-${JSON.stringify(settings)}`} settings={settings} />
          <p className="version">ChartFill {browser.runtime.getManifest().version}</p>
        </>
      )}

      <p className="save-reminder">
        ChartFill saves bookings in Eyefinity and checks the calendar. It stops and asks you when it is unsure.
      </p>
    </main>
  );
}

type SyncView = Pick<RunState, 'lastSync' | 'lastWideSync' | 'syncWait'> & { syncing: boolean };

const clock = (at: number) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** One line under the name: all is well, or the first thing missing and the button that fixes it. */
function ConnectionLine({ conn, sync: { lastSync: sync, lastWideSync: wide, syncWait, syncing } }: { conn: Connection; sync: SyncView }) {
  const problem: { text: string; fix?: string; act?: () => void } | null = !conn.signedIn
    ? conn.webappTab ? { text: 'Not connected', fix: 'Connect', act: () => void connectWebapp() } : { text: 'Not connected' }
    : conn.eyefinity === 'closed'
      ? { text: 'Eyefinity is not open', fix: 'Open Eyefinity', act: () => void showEyefinity(null) }
      : conn.eyefinity === 'open'
        ? { text: 'Eyefinity calendar not open', fix: 'Show Eyefinity', act: () => void showEyefinity(conn.eyefinityTabId) }
        : null;
  if (!conn.ready) return <p className="conn">Checking the connection…</p>;
  return (
    <p className="conn" role="status">
      {problem ? (
        <>
          <span className="state warn"><Icon name="alert" size={15} />{problem.text}</span>
          {problem.fix && <button onClick={problem.act}>{problem.fix}</button>}
        </>
      ) : (
        <span className="state good"><Icon name="check-circle" size={15} />Eyefinity connected · Signed in</span>
      )}
      {/* When the calendar last reached the server, and if not, why: shown even while another problem is. */}
      {syncing && <span className="sync">Syncing calendar…</span>}
      {!syncing && sync?.ok && !sync.text && <span className="sync">Calendar synced {clock(sync.at)}</span>}
      {!syncing && sync?.ok && sync.text && <span className="state warn"><Icon name="alert" size={15} />Calendar synced {clock(sync.at)}, but {sync.text}</span>}
      {!syncing && sync && !sync.ok && <span className="state warn"><Icon name="alert" size={15} />Calendar not synced · {clock(sync.at)}{sync.text ? `. ${sync.text}` : ''}</span>}
      {!syncing && wide && (!wide.ok || wide.text) && <span className="state warn"><Icon name="alert" size={15} />{wide.ok ? 'Next 60 days synced' : 'Next 60 days not synced'} · {clock(wide.at)}{wide.text ? `. ${wide.text}` : ''}</span>}
      {!syncing && !sync && !problem && <span className="sync">Calendar not synced yet{syncWait ? ` · ${syncWait}` : ''}</span>}
      <button className="sync-now" disabled={syncing} aria-label="Sync the calendar now" title="Sync the calendar now" onClick={() => void browser.runtime.sendMessage({ type: 'SYNC_CALENDAR_NOW' }).catch(() => undefined)}>
        <Icon name="refresh" size={15} />
      </button>
    </p>
  );
}

export default App;
