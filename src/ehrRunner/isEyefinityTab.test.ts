import { describe, expect, it } from 'vitest';
import { isEyefinityTab } from './runner';

describe('isEyefinityTab', () => {
  it('finds a loaded Eyefinity tab', () => {
    expect(isEyefinityTab({ url: 'https://pm.eyefinity.com/Appointments/Calendar' })).toBe(true);
  });

  it('finds a tab still loading its first Eyefinity page, so no second window opens', () => {
    expect(isEyefinityTab({ url: '', pendingUrl: 'https://pm.eyefinity.com/Appointments/Calendar' })).toBe(true);
  });

  it('ignores other sites, including look-alike hosts', () => {
    expect(isEyefinityTab({ url: 'http://localhost:5173/' })).toBe(false);
    expect(isEyefinityTab({ url: 'https://pm.eyefinity.com.evil.test/' })).toBe(false);
    expect(isEyefinityTab({})).toBe(false);
  });
});
