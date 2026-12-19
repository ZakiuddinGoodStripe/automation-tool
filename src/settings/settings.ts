/** The one server ChartFill talks to. Fixed, not a setting: it rarely changes, so nobody has to type it. */
export const SERVER_URL = 'https://doctor-assistant-api.azurewebsites.net/';

export interface Settings {
  /** The server the desk's bookings come from and the calendar export goes to. Fixed to SERVER_URL; whatever is stored is ignored. */
  appointmentsUrl: string;
}

export const DEFAULT_SETTINGS: Settings = {
  appointmentsUrl: SERVER_URL,
};

/** Storage can hold anything (old versions, hand edits); never trust its shape. */
export function normalizeSettings(_raw: unknown): Settings {
  return { appointmentsUrl: SERVER_URL };
}

export type EndpointCheck =
  | { ok: true; url: string; host: string; originPattern: string }
  | { ok: false; error: string };

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The endpoint must be HTTPS (plain HTTP only for a local test server) and
 * carry no credentials in the URL. Returns the match pattern the extension
 * must be granted before it may call that host.
 */
export function validateEndpoint(input: string, what = 'server'): EndpointCheck {
  const text = input.trim();
  if (!text) return { ok: false, error: `Enter the ${what} URL.` };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: 'That is not a valid URL. Example: https://api.service.example/appointments' };
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    return { ok: false, error: 'The URL must start with https:// (plain http is only allowed for localhost).' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'Do not put a username or password in the URL.' };
  }
  url.hash = '';
  return {
    ok: true,
    url: url.toString(),
    host: url.host,
    originPattern: `${url.protocol}//${url.hostname}/*`,
  };
}
