import { describe, expect, it, vi } from 'vitest';
import { readDayData, type ReadDayDeps } from './readDay';
import type { RawEvent } from '../appointments/appointments';

const ev = (id: number, resourceId: number, hour = 9): RawEvent => ({
  id,
  resourceId,
  PatientId: id,
  FirstName: 'Ann',
  LastName: 'Lee',
  start_date: new Date(2026, 11, 10, hour, 0),
  end_date: new Date(2026, 11, 10, hour, 30),
});

function make(over: Partial<ReadDayDeps> = {}) {
  const calls: string[] = [];
  const deps: ReadDayDeps = {
    dialogOpen: () => false,
    shownNames: () => ['Bhuta, Priya'],
    options: () => [
      { value: '8671', text: 'Bhuta, Priya' },
      { value: '9000', text: 'Campos, Ruby' },
    ],
    shownId: () => '8671',
    pickProvider: vi.fn(async () => undefined),
    fetchEvents: async () => [ev(1, 8671, 9), ev(2, 9000, 10)],
    weekOnScreen: () => true,
    readAreas: () => [{ css: 'available_section', start: 540, end: 600 }],
    readAreasAfterWeekSwitch: vi.fn(async () => [{ css: 'available_section', start: 540, end: 600 }]),
    ...over,
  };
  return { deps, calls };
}
const day = '2026-12-10';

describe('readDayData', () => {
  it('reads the visits while a dialog is open, and the shading of the week on screen', async () => {
    const { deps } = make({ dialogOpen: () => true });
    const r = await readDayData(deps, day, 'Bhuta, Priya', false);
    expect(r.appointments.map((a) => a.appointmentId)).toEqual(['1']);
    expect(r.areas).not.toBeNull();
  });

  it('with a dialog open and the week not on screen: visits, areas null, and the calendar view is never changed', async () => {
    const { deps } = make({ dialogOpen: () => true, weekOnScreen: () => false });
    const r = await readDayData(deps, day, 'Bhuta, Priya', false);
    expect(r.appointments).toHaveLength(1);
    expect(r.areas).toBeNull();
    expect(deps.readAreasAfterWeekSwitch).not.toHaveBeenCalled();
    expect(deps.pickProvider).not.toHaveBeenCalled();
  });

  it('with no dialog open and the week not on screen, the week is switched for the shading as before', async () => {
    const { deps } = make({ weekOnScreen: () => false });
    const r = await readDayData(deps, day, 'Bhuta, Priya', false);
    expect(deps.readAreasAfterWeekSwitch).toHaveBeenCalledTimes(1);
    expect(r.areas).not.toBeNull();
  });

  it("reads another provider's visits by resource id, with no shading, without touching the Resource box", async () => {
    const { deps } = make({ dialogOpen: () => true });
    const r = await readDayData(deps, day, 'Campos, Ruby', false);
    expect(r.appointments.map((a) => a.appointmentId)).toEqual(['2']);
    expect(r.areas).toBeNull();
    expect(deps.pickProvider).not.toHaveBeenCalled();
  });

  it('matches the provider name ignoring case and spacing', async () => {
    const { deps } = make();
    const r = await readDayData(deps, day, ' campos,  ruby ', false);
    expect(r.appointments.map((a) => a.appointmentId)).toEqual(['2']);
  });

  it('reports "showing another provider" only when the name is in no option', async () => {
    const { deps } = make();
    await expect(readDayData(deps, day, 'Nobody, Here', false)).rejects.toThrow(/The calendar is showing Bhuta, Priya/);
  });

  it('with the side panel (switch on) a dialog stays an error, and the provider is picked', async () => {
    const open = make({ dialogOpen: () => true });
    await expect(readDayData(open.deps, day, 'Bhuta, Priya', true)).rejects.toThrow('A dialog is open in Eyefinity. Close it first.');
    const { deps } = make();
    await readDayData(deps, day, 'Bhuta, Priya', true);
    expect(deps.pickProvider).toHaveBeenCalledWith('Bhuta, Priya');
  });

  it('fails when the week was not fully read', async () => {
    const { deps } = make({ fetchEvents: async () => { throw new Error('Eyefinity did not send the calendar'); } });
    await expect(readDayData(deps, day, 'Bhuta, Priya', false)).rejects.toThrow(/Could not read Eyefinity's calendar/);
  });
});
