export interface EyefinityLogin {
  officeId: string;
  username: string;
  password: string;
}

/** Sets a box the way typing would, so the page's own scripts see the change. */
function setValue(box: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (setter) setter.call(box, value);
  else box.value = value;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * Types the login into Eyefinity's sign-in page and presses Login, once. Returns false, touching nothing, when the page
 * is not the sign-in form (a changed page is reported, never guessed at).
 */
export function fillLogin(doc: Document, login: EyefinityLogin): boolean {
  const office = doc.querySelector<HTMLInputElement>('input#practiceLocationId');
  const user = doc.querySelector<HTMLInputElement>('input#loginName');
  const pass = doc.querySelector<HTMLInputElement>('input#password');
  const button = doc.querySelector<HTMLButtonElement>('button#btnLogin');
  if (!office || !user || !pass || !button) return false;
  setValue(office, login.officeId);
  setValue(user, login.username);
  setValue(pass, login.password);
  button.click();
  return true;
}
