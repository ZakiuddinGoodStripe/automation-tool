import type { FormConfig } from './types';

type DetectDoc = Pick<Document, 'querySelector'> & Partial<Pick<Document, 'querySelectorAll'>>;

function hasVisible(doc: DetectDoc, selector: string): boolean {
  if (!doc.querySelectorAll) return false;
  try {
    return Array.from(doc.querySelectorAll(selector)).some((el) => (el as HTMLElement).offsetParent !== null);
  } catch {
    return false;
  }
}

/**
 * Matches the current page against the registry. URL pattern is the
 * primary signal - EHR routes are usually form-specific. domSignature,
 * when present, must also be found in the DOM as a secondary
 * confirmation; omit it in a form's config when the route alone is
 * unambiguous. visibleSignature must match a shown element, for forms that
 * share one dialog with another form.
 */
export function detectForm(
  registry: FormConfig[],
  url: string,
  doc: DetectDoc,
): FormConfig | undefined {
  return registry.find((config) => {
    if (!new RegExp(config.match.urlPattern).test(url)) {
      return false;
    }
    if (config.match.domSignature && !doc.querySelector(config.match.domSignature)) {
      return false;
    }
    if (config.match.visibleSignature && !hasVisible(doc, config.match.visibleSignature)) {
      return false;
    }
    return true;
  });
}
