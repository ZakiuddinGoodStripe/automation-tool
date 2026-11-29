export interface Settings {
  /** The server the desk's bookings come from and the calendar export goes to; empty = not configured. */
  appointmentsUrl: string;
}

export const DEFAULT_SETTINGS: Settings = {
  appointmentsUrl: '',
};

/** Storage can hold anything (old versions, hand edits); never trust its shape. */
export function normalizeSettings(raw: unknown): Settings {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    appointmentsUrl: typeof r.appointmentsUrl === 'string' ? r.appointmentsUrl : '',
  };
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
