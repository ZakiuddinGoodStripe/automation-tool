import { useEffect, useState } from 'react';
import { TOKEN_KEY } from '@/src/api/sendAppointments';
import type { AppointmentsSignInResponse, SendAppointmentsResponse } from '@/src/messages';
import { validateEndpoint, type Settings } from '@/src/settings/settings';
import { saveSettings } from '@/src/settings/settingsStore';

type Notice = { kind: 'ok' | 'bad'; text: string } | null;

interface Props {
  settings: Settings;
  onSaved(next: Settings): void;
}

/** Where exported appointments are sent. The front-desk operator signs in with their code; only the resulting session token is kept, until the browser closes. */
function AppointmentsSettings({ settings, onSaved }: Props) {
  const [url, setUrl] = useState(settings.appointmentsUrl);
  const [code, setCode] = useState('');
  const [signedIn, setSignedIn] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);

  const dirty = url !== settings.appointmentsUrl;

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

  async function save() {
    setNotice(null);
    setBusy(true);
    try {
      // Clearing the URL turns sending off.
      if (!url.trim()) {
        const next = await saveSettings({ appointmentsUrl: '' });
        onSaved(next);
        return setNotice({ kind: 'ok', text: 'Saved. The server is off.' });
      }
      const check = validateEndpoint(url, 'appointments service');
      if (!check.ok) return setNotice({ kind: 'bad', text: check.error });
      // Must run inside this click: Chrome only shows the permission prompt for a user gesture.
      const granted = await browser.permissions.request({ origins: [check.originPattern] });
      if (!granted) return setNotice({ kind: 'bad', text: `Access to ${check.host} was not granted, so appointments cannot be sent there.` });
      const next = await saveSettings({ appointmentsUrl: check.url });
      setUrl(next.appointmentsUrl);
      onSaved(next);
      setNotice({ kind: 'ok', text: 'Saved.' });
    } catch (err) {
      setNotice({ kind: 'bad', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function signIn() {
    setNotice(null);
    setBusy(true);
    try {
      const res = (await browser.runtime.sendMessage({ type: 'APPOINTMENTS_SIGN_IN', code })) as AppointmentsSignInResponse;
      if (res.ok) {
        setCode('');
        setNotice({ kind: 'ok', text: 'Signed in.' });
      } else {
        setNotice({ kind: 'bad', text: res.error });
      }
    } catch (err) {
      setNotice({ kind: 'bad', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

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
        <p className="hint">Where ChartFill gets the desk's bookings. Leave empty to turn it off.</p>
        <label className="field">
          <span>Server address</span>
          <input
            type="url"
            inputMode="url"
            placeholder="https://api.service.example/appointments"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <div className="actions">
          <button className="primary" onClick={save} disabled={busy || !dirty}>
            Save
          </button>
          <button
            className="secondary"
            onClick={test}
            disabled={busy || dirty || !settings.appointmentsUrl || !signedIn}
            title={dirty ? 'Save first' : !signedIn ? 'Sign in first' : undefined}
          >
            Test connection
          </button>
        </div>
      </section>

      <section className="settings-block" aria-labelledby="signin-h">
        <h2 id="signin-h">Sign in {signedIn && <em className="saved">Signed in</em>}</h2>
        <label className="field">
          <span>Front-desk code</span>
          <input
            type="password"
            placeholder={signedIn ? 'Type to sign in again' : "Enter the extension's code"}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !busy && !dirty && settings.appointmentsUrl && code && void signIn()}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <div className="actions">
          <button className="primary" onClick={signIn} disabled={busy || dirty || !settings.appointmentsUrl || !code}>
            Sign in
          </button>
        </div>
        {!settings.appointmentsUrl && <p className="hint">Save the server address first.</p>}
      </section>

      {notice && <p className={notice.kind === 'ok' ? 'msg ok' : 'msg bad'} role={notice.kind === 'ok' ? 'status' : 'alert'}>{notice.text}</p>}
    </>
  );
}

export default AppointmentsSettings;
