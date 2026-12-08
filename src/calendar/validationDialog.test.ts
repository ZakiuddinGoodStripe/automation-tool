import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { isInsuranceOnly, readValidationDialog } from './validationDialog';

const dialog = (warning: string) => `<div class="modal show"><div class="modal-header"><h4>Appointment Validation</h4></div>
  <div class="modal-body"><div>Please review the following items before proceeding</div>${warning}</div>
  <div class="modal-footer"><button>Go back and edit appointment</button><button id="go">Schedule appointment</button></div></div>`;
const shown = () => true;

describe('Appointment Validation dialog', () => {
  it('finds the dialog, its warning and the Schedule button', () => {
    const doc = new JSDOM(dialog('<b>Insurance</b><p>No Insurance has been entered.</p>')).window.document;
    const d = readValidationDialog(doc, shown)!;
    expect(d.items).toMatch(/No Insurance has been entered/);
    expect(d.schedule?.id).toBe('go');
    expect(isInsuranceOnly(d.items)).toBe(true);
  });

  it('accepts the warning whether or not a space separates the heading', () => {
    expect(isInsuranceOnly('Insurance No Insurance has been entered.')).toBe(true);
    expect(isInsuranceOnly('InsuranceNo Insurance has been entered.')).toBe(true);
    expect(isInsuranceOnly('Provider is not available.')).toBe(false);
  });

  it('does not accept any other warning', () => {
    const doc = new JSDOM(dialog('<b>Insurance</b><p>No Insurance has been entered.</p><b>Provider</b><p>Provider is not available.</p>')).window.document;
    expect(isInsuranceOnly(readValidationDialog(doc, shown)!.items)).toBe(false);
  });

  it('ignores notices Eyefinity keeps in the dialog but hides (the real dialog holds an unavailable-time notice and a required-fields banner)', () => {
    const real = dialog(
      '<div class="d-none">Required fields must be addressed before continuing</div>' +
        '<div class="d-none">Closed/Unavailable TimesThe resource is not available for the time you\'ve chosen.</div>' +
        '<b>Insurance</b><p>No Insurance has been entered.</p>',
    );
    const doc = new JSDOM(real).window.document;
    const visible = (el: HTMLElement) => !el.closest('.d-none');
    const d = readValidationDialog(doc, visible)!;
    expect(isInsuranceOnly(d.items)).toBe(true);
    // The same notice, when shown, still stops it.
    expect(isInsuranceOnly(readValidationDialog(doc, shown)!.items)).toBe(false);
  });

  it('finds a jQuery UI style dialog, with a link or an input as the button', () => {
    const ui = `<div class="ui-dialog"><div class="ui-dialog-titlebar"><span class="ui-dialog-title">Appointment Validation</span></div>
      <div class="ui-dialog-content"><div>Please review the following items before proceeding</div><strong>Insurance</strong><div>No Insurance has been entered.</div></div>
      <div class="ui-dialog-buttonpane"><button>Go back and edit appointment</button>__BTN__</div></div>`;
    const link = new JSDOM(ui.replace('__BTN__', '<a id="go" href="#"><span>Schedule appointment</span></a>')).window.document;
    const a = readValidationDialog(link, shown)!;
    expect(a.schedule?.id).toBe('go');
    expect(isInsuranceOnly(a.items)).toBe(true);
    const input = new JSDOM(ui.replace('__BTN__', '<input id="go" type="button" value="Schedule appointment">')).window.document;
    expect(readValidationDialog(input, shown)?.schedule?.id).toBe('go');
  });

  it('ignores a Schedule appointment button that is not in the validation dialog', () => {
    const doc = new JSDOM('<div><button>Schedule appointment</button></div>').window.document;
    expect(readValidationDialog(doc, shown)).toBeNull();
  });

  it('finds the real markup by the button id, ignoring its hidden exception buttons', () => {
    const real = `<div class="modal show"><div class="modal-header"><h5>Appointment Validation</h5></div>
      <div class="modal-body"><div>Please review the following items before proceeding</div><b>Insurance</b><div>No Insurance has been entered.</div></div>
      <div class="modal-footer"><button id="btnValidationModalCancel">Go back and edit appointment</button>
        <div><button id="btnValidationModalYes">Schedule appointment</button><button class="d-none" id="btnValidationModalEditException">Edit Exception Details </button>
        <button class="d-none" id="btnValidationModalCreateException">Create Exception</button></div></div></div>`;
    const d = readValidationDialog(new JSDOM(real).window.document, shown)!;
    expect(d.schedule?.id).toBe('btnValidationModalYes');
    expect(isInsuranceOnly(d.items)).toBe(true);
  });

  it('is null when the dialog is not showing or not there', () => {
    const doc = new JSDOM(dialog('<p>No Insurance has been entered.</p>')).window.document;
    expect(readValidationDialog(doc, () => false)).toBeNull();
    expect(readValidationDialog(new JSDOM('<p>Calendar</p>').window.document, shown)).toBeNull();
  });
});
