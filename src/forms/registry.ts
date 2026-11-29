import type { FormConfig } from './types';
import { examFormConfig } from './examForm.config';
import { newAppointmentFormConfig } from './newAppointmentForm.config';
import { newPatientFormConfig } from './newPatientForm.config';

// The patient form shares the appointment dialog's modal, so it is listed first: it only matches while it is shown.
export const formRegistry: FormConfig[] = [examFormConfig, newPatientFormConfig, newAppointmentFormConfig];

export function getFormConfig(formType: string): FormConfig | undefined {
  return formRegistry.find((config) => config.formType === formType);
}
