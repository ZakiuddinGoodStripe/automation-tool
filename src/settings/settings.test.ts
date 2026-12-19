import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, normalizeSettings, SERVER_URL, validateEndpoint } from './settings';

describe('validateEndpoint', () => {
  it('accepts https and returns the permission pattern for the host, without port or path', () => {
    const r = validateEndpoint(' https://api.hospital.example:8443/chartfill/v1#top ');
    expect(r).toEqual({
      ok: true,
      url: 'https://api.hospital.example:8443/chartfill/v1',
      host: 'api.hospital.example:8443',
      originPattern: 'https://api.hospital.example/*',
    });
  });

  it('allows plain http only for localhost', () => {
    expect(validateEndpoint('http://localhost:3000/fill').ok).toBe(true);
    expect(validateEndpoint('http://127.0.0.1:3000/fill').ok).toBe(true);
    const r = validateEndpoint('http://api.hospital.example/fill');
    expect(r.ok).toBe(false);
  });

  it('rejects empty, malformed, other schemes and credentials in the URL', () => {
    for (const bad of ['', '   ', 'not a url', 'ftp://host/x', 'https://user:pass@host/x', 'javascript:alert(1)']) {
      expect(validateEndpoint(bad).ok).toBe(false);
    }
  });
});

describe('settings', () => {
  it('survives garbage in storage and drops what older versions kept', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({ appointmentsUrl: 5 })).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({ appointmentsUrl: 'https://a.example/x', mode: 'live', apiKey: 'secret' })).toEqual({ appointmentsUrl: SERVER_URL });
  });

  it('ignores a stored server address: the server is fixed', () => {
    expect(normalizeSettings({ appointmentsUrl: 'https://other.example/' }).appointmentsUrl).toBe(SERVER_URL);
  });
});
