import { describe, expect, it, vi } from 'vitest';
import { reopenTab } from './reopenTab';

const CALENDAR = 'https://pm.eyefinity.com/Appointments/Calendar';
const LOGIN = 'https://pm.eyefinity.com/Login?ReturnUrl=%2FAppointments%2FCalendar';

function make(tab: { url?: string; pendingUrl?: string }) {
  return {
    get: vi.fn(async (_id: number) => tab),
    update: vi.fn(async (_id: number, _props: { url: string }) => undefined),
  };
}

describe('reopenTab', () => {
  it('navigates the tab to its own URL with update', async () => {
    const tabs = make({ url: LOGIN });
    await reopenTab(tabs, 7, CALENDAR);
    expect(tabs.update).toHaveBeenCalledWith(7, { url: LOGIN });
  });

  it('strips the #fragment so the page really loads', async () => {
    const tabs = make({ url: `${LOGIN}#top` });
    await reopenTab(tabs, 7, CALENDAR);
    expect(tabs.update).toHaveBeenCalledWith(7, { url: LOGIN });
  });

  it('uses pendingUrl when url is empty', async () => {
    const tabs = make({ url: '', pendingUrl: LOGIN });
    await reopenTab(tabs, 7, CALENDAR);
    expect(tabs.update).toHaveBeenCalledWith(7, { url: LOGIN });
  });

  it('uses the fallback URL when the tab has neither', async () => {
    const tabs = make({});
    await reopenTab(tabs, 7, CALENDAR);
    expect(tabs.update).toHaveBeenCalledWith(7, { url: CALENDAR });
  });

  it('never reloads (no Confirm Form Resubmission prompt)', async () => {
    const reload = vi.fn();
    const tabs = { ...make({ url: LOGIN }), reload };
    await reopenTab(tabs, 7, CALENDAR);
    expect(reload).not.toHaveBeenCalled();
  });

  it('rejects when the tab is gone', async () => {
    const tabs = make({});
    tabs.get.mockRejectedValueOnce(new Error('No tab with id'));
    await expect(reopenTab(tabs, 7, CALENDAR)).rejects.toThrow('No tab');
    expect(tabs.update).not.toHaveBeenCalled();
  });
});
