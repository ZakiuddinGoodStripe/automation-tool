import { describe, expect, it } from 'vitest';
import { calendarAfterSignIn } from './calendarAfterSignIn';

const NOW = 1_000_000;
const SOON = NOW + 60_000;

describe('calendarAfterSignIn', () => {
  it('does nothing without a pending sign-in', () => {
    expect(calendarAfterSignIn('https://pm.eyefinity.com/Home', undefined, NOW)).toBe('wait');
  });

  it('opens the calendar when the sign-in landed elsewhere', () => {
    expect(calendarAfterSignIn('https://pm.eyefinity.com/Home/Index', SOON, NOW)).toBe('go');
  });

  it('just clears when the sign-in landed on the calendar', () => {
    expect(calendarAfterSignIn('https://pm.eyefinity.com/Appointments/Calendar', SOON, NOW)).toBe('clear');
  });

  it('waits on the sign-in page', () => {
    expect(calendarAfterSignIn('https://pm.eyefinity.com/Login?ReturnUrl=%2FAppointments%2FCalendar', SOON, NOW)).toBe('wait');
  });

  it('ignores other sites', () => {
    expect(calendarAfterSignIn('http://localhost:5173/', SOON, NOW)).toBe('wait');
  });

  it('never moves a page once the window has passed', () => {
    expect(calendarAfterSignIn('https://pm.eyefinity.com/Patient/Demographics', NOW - 1, NOW)).toBe('clear');
  });
});
