/**
 * Eyefinity's "Appointment Validation" dialog: after Save it lists what the visit lacks and asks "Go back and edit
 * appointment" or "Schedule appointment". The desk books before the insurance card arrives, so "No Insurance has been
 * entered" is expected. ChartFill presses "Schedule appointment" on every warning (saveOutcome.ts).
 */
export interface ValidationDialog {
  /** The warnings, without the dialog's title, lead-in and button labels. */
  items: string;
  schedule: HTMLElement | null;
}

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** The text a person sees: Eyefinity keeps hidden notices in the dialog (unavailable time, required fields) that only appear when they apply. */
function visibleText(root: HTMLElement, isShown: (el: HTMLElement) => boolean): string {
  const parts: string[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === 3) parts.push(n.nodeValue ?? '');
    else if (n.nodeType === 1 && isShown(n as HTMLElement)) {
      n.childNodes.forEach(walk);
      parts.push(' ');
    }
  };
  walk(root);
  return clean(parts.join(''));
}
const FRAME = [/Appointment Validation/gi, /Please review the following items before proceeding/gi, /Go back and edit appointment/gi, /Schedule appointment/gi];

/**
 * Found by Eyefinity's button id, else from its own "Schedule appointment" button, whatever markup wraps the dialog (Bootstrap modal, jQuery UI dialog,
 * bootbox): the dialog is the nearest ancestor of that button that also holds the title "Appointment Validation".
 */
export function readValidationDialog(doc: Document, isShown: (el: HTMLElement) => boolean): ValidationDialog | null {
  // Eyefinity's own markup: a Bootstrap modal whose "Schedule appointment" button is #btnValidationModalYes.
  const yes = doc.querySelector<HTMLElement>('#btnValidationModalYes');
  const modal = yes?.closest<HTMLElement>('.modal');
  if (yes && modal && isShown(yes)) {
    const items = FRAME.reduce((text, re) => text.replace(re, ' '), visibleText(modal, isShown)).replace(/\s+/g, ' ').trim();
    return { items: items.replace(/Edit Exception Details|Create Exception/gi, ' ').replace(/\s+/g, ' ').trim(), schedule: yes };
  }

  const wanted = /^schedule appointment$/i;
  const labels: HTMLElement[] = [];
  const walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (wanted.test(clean(n.nodeValue)) && n.parentElement) labels.push(n.parentElement);
  }
  labels.push(...[...doc.querySelectorAll<HTMLInputElement>('input[type="button"], input[type="submit"]')].filter((i) => wanted.test(clean(i.value))));

  for (const label of labels) {
    if (!isShown(label)) continue;
    let box: HTMLElement | null = label.parentElement;
    while (box && !/Appointment Validation/i.test(box.textContent ?? '')) box = box.parentElement;
    if (!box) continue;
    const items = FRAME.reduce((text, re) => text.replace(re, ' '), visibleText(box, isShown)).replace(/\s+/g, ' ').trim();
    return { items, schedule: label.closest<HTMLElement>('button, a, input, [role="button"]') ?? label };
  }
  return null;
}

/** True only when the one warning is the missing insurance. */
export const isInsuranceOnly = (items: string): boolean => /^(insurance\s*)?no insurance has been entered\.?$/i.test(items.trim());
