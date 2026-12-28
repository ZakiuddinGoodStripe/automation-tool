import { JSDOM } from 'jsdom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RawEvent } from '../appointments/appointments';
import { cancelVisit, type CancelPage } from './cancelVisit';

// The box as recorded in Eyefinity on 2026-12-27.
const HTML = `<div id="addApptModal" class="modal fade"></div>
<div id="confirmationModal" class="modal fade summaryPanelExpanded" style="display:none"><div class="modal-dialog"><div class="modal-content">
<div class="modal-header"><h4 class="modal-title"></h4><button class="close">×</button></div><div class="modal-body"></div>
<div class="modal-footer"><button id="btnConfirmationModalCancel">No</button><button id="btnYes">Yes</button></div></div></div></div>`;
const visit = { appointmentId: '7', lastName: 'Lee', date: '2026-12-29', startTime: '10:00' };

describe('cancelVisit', () => {
  let doc: Document;
  let events: RawEvent[];
  let askedId: unknown;
  let title: string;
  let page: CancelPage;
  const yes = vi.fn();
  const no = vi.fn();
  const ev = (over: Partial<RawEvent> = {}): RawEvent => ({ id: 7, PatientId: 5, FirstName: 'Ann', LastName: 'Lee', start_date: new Date(2026, 11, 29, 10), end_date: new Date(2026, 11, 29, 10, 30), text: '', ...over });
  const box = () => doc.querySelector<HTMLElement>('#confirmationModal')!;
  let fading: boolean; // Bootstrap 5 ignores hide() until the fade-in ends; in a background tab that can take very long
  const close = () => {
    if (fading) return;
    box().classList.remove('show');
    box().style.display = 'none';
  };

  beforeEach(() => {
    yes.mockReset();
    no.mockReset();
    doc = new JSDOM(HTML).window.document;
    events = [ev()];
    title = 'Cancel Appointment';
    askedId = undefined;
    fading = false;
    doc.querySelector('#btnYes')!.addEventListener('click', () => (yes(), close()));
    doc.querySelector('#btnConfirmationModalCancel')!.addEventListener('click', () => (no(), close()));
    page = {
      events: () => events,
      showDay: vi.fn(async () => undefined),
      askCancel: vi.fn((id: number | string) => {
        askedId = id;
        box().querySelector('.modal-title')!.textContent = title;
        box().classList.add('show');
        box().style.display = 'block';
      }),
      askedId: () => askedId,
      until: async (t) => t(),
      sleep: async () => undefined,
    };
  });

  it('asks for the visit and presses Yes once', async () => {
    await cancelVisit(visit, page, doc);
    expect(page.askCancel).toHaveBeenCalledWith(7);
    expect(yes).toHaveBeenCalledTimes(1);
  });

  it('is not left with an open box when the tab is in the background', async () => {
    const show = page.askCancel;
    page.askCancel = (id) => {
      show(id);
      fading = box().classList.contains('fade'); // only a box with the fade class is animated
    };
    await cancelVisit(visit, page, doc);
    expect(yes).toHaveBeenCalledTimes(1);
    expect(box().classList.contains('show')).toBe(false);
    expect(box().classList.contains('fade')).toBe(true); // the page's own box is as it was
  });

  it.each<[string, () => void]>([
    ['the visit is not loaded', () => (events = [])],
    ['it is at another time', () => (events = [ev({ start_date: new Date(2026, 11, 29, 11) })])],
    ['it is another patient', () => (events = [ev({ LastName: 'Gomez' })])],
    ['the patient is checked in', () => (events = [ev({ text: '<div></div> Exam<br/>Checked In' })])],
    ['another dialog is open', () => doc.querySelector('#addApptModal')!.classList.add('show')],
  ])('asks nothing when %s', async (_name, arrange) => {
    arrange();
    await expect(cancelVisit(visit, page, doc)).rejects.toThrow();
    expect(page.askCancel).not.toHaveBeenCalled();
    expect(yes).not.toHaveBeenCalled();
  });

  it('names the dialog that is in the way', async () => {
    doc.querySelector('#addApptModal')!.classList.add('show');
    await expect(cancelVisit(visit, page, doc)).rejects.toThrow('A dialog is open in Eyefinity (addApptModal).');
  });

  it('answers No when the box is the Delete one', async () => {
    title = 'Delete Appointment';
    await expect(cancelVisit(visit, page, doc)).rejects.toThrow('does not know');
    expect(yes).not.toHaveBeenCalled();
    expect(no).toHaveBeenCalledTimes(1);
  });

  it('answers No when the box is about another visit', async () => {
    page.askedId = () => 8;
    await expect(cancelVisit(visit, page, doc)).rejects.toThrow('does not know');
    expect(yes).not.toHaveBeenCalled();
  });

  it('says so when Eyefinity shows another message after Yes', async () => {
    yes.mockImplementation(() => doc.querySelector('#addApptModal')!.classList.add('show'));
    await expect(cancelVisit(visit, page, doc)).rejects.toThrow('Look at what it says');
  });
});
