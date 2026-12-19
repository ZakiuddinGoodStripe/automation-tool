import { useEffect, useState } from 'react';
import { TOKEN_KEY } from '@/src/api/sendAppointments';
import type { SendAppointmentsResponse } from '@/src/messages';
import { SERVER_URL, type Settings } from '@/src/settings/settings';

type Notice = { kind: 'ok' | 'bad'; text: string } | null;

interface Props {
  settings: Settings;
}

/** Where exported appointments are sent. The session itself comes from the Dr. Priya web app; the token is kept only until the browser closes. */
function AppointmentsSettings({ settings }: Props) {
  const [signedIn, setSignedIn] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);

  // The token itself stays with the background worker; here we only learn whether there is one.
  useEffect(() => {
    const refresh = () => browser.storage.session.get(TOKEN_KEY).then((s) => setSignedIn(Boolean(s[TOKEN_KEY])), () => undefined);
    refresh();
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'session' && TOKEN_KEY in changes) refresh();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  }, []);

  async function test() {
    setNotice(null);
    setBusy(true);
    try {
      const res = (await browser.runtime.sendMessage({ type: 'TEST_APPOINTMENTS_CONNECTION' })) as SendAppointmentsResponse;
      setNotice(res.ok ? { kind: 'ok', text: `Connected (${res.ms} ms). No patient data was sent.` } : { kind: 'bad', text: res.error });
    } catch (err) {
      setNotice({ kind: 'bad', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="settings-block" aria-labelledby="server-h">
        <h2 id="server-h">Server</h2>
        <p className="hint">ChartFill sends to {new URL(SERVER_URL).host}.</p>
        <div className="actions">
          <button className="secondary" onClick={test} disabled={busy || !settings.appointmentsUrl || !signedIn} title={!signedIn ? 'Not connected' : undefined}>
            Test connection
          </button>
        </div>
      </section>

      {notice && <p className={notice.kind === 'ok' ? 'msg ok' : 'msg bad'} role={notice.kind === 'ok' ? 'status' : 'alert'}>{notice.text}</p>}
    </>
  );
}

export default AppointmentsSettings;
