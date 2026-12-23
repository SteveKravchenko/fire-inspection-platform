/** Markup that is already safe to put in a page. Only `html` and `raw` make one. */
export class Html {
  constructor(readonly text: string) {}
  toString() {
    return this.text;
  }
}
const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPES[char]!);
export const raw = (text: string) => new Html(text);
export const join = (parts: Html[], separator = '') => new Html(parts.map((part) => part.text).join(separator));

/** Template tag that escapes every value, so a customer name can never become markup. */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  let out = strings[0]!;
  values.forEach((value, i) => {
    out +=
      (value instanceof Html
        ? value.text
        : value === false || value === null || value === undefined
          ? ''
          : escapeHtml(value)) + strings[i + 1]!;
  });
  return new Html(out);
}
