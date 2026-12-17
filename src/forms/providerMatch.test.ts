import { describe, expect, it } from 'vitest';
import { matchProvider } from './providerMatch';

describe('matchProvider', () => {
  it('matches the same person in a different word order, ignoring titles and case', () => {
    expect(matchProvider(['Dr. Priya Bhuta'], 'Bhuta, Priya')).toEqual({ ok: true, text: 'Dr. Priya Bhuta' });
    expect(matchProvider(['Dr. Priya Bhuta', 'Dr. Sam Rao'], 'priya bhuta, OD')).toEqual({ ok: true, text: 'Dr. Priya Bhuta' });
  });
  it('refuses when nothing matches, even if there is only one real option', () => {
    const r = matchProvider(['Dr. Sam Rao'], 'Bhuta, Priya');
    expect(r.ok).toBe(false);
    expect(matchProvider([], 'Bhuta, Priya').ok).toBe(false);
  });
  it('refuses a partial name', () => {
    expect(matchProvider(['Dr. Priya Bhuta'], 'Bhuta').ok).toBe(false);
  });
  it('refuses when two options match', () => {
    const r = matchProvider(['Dr. Priya Bhuta', 'Bhuta, Priya'], 'Priya Bhuta');
    expect(r).toEqual({ ok: false, problem: expect.stringContaining('2 Provider options') });
  });
  it('refuses an empty name', () => {
    expect(matchProvider(['Dr. Priya Bhuta'], 'Dr.').ok).toBe(false);
  });
});
