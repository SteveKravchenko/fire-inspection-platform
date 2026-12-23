import type { DeficiencyType, PriceKind, QuoteStatus } from './enums';

export interface PricedLine {
  quantity: number;
  unitPriceCents: number;
}

export const lineTotal = (line: PricedLine): number => line.quantity * line.unitPriceCents;
export const quoteTotal = (lines: PricedLine[]): number => lines.reduce((sum, line) => sum + lineTotal(line), 0);

/** What an approval of some or all lines makes of the quote. */
export function quoteOutcome(
  lines: { approved: boolean }[],
): Extract<QuoteStatus, 'approved' | 'partially_approved' | 'declined'> {
  const approved = lines.filter((line) => line.approved).length;
  if (approved === 0) return 'declined';
  return approved === lines.length ? 'approved' : 'partially_approved';
}

interface PriceItemLike {
  id: string;
  name: string;
  kind: PriceKind;
  unitPriceCents: number;
}

const KEYWORDS: Record<DeficiencyType, string[]> = {
  missing: ['new', 'replace', 'extinguisher'],
  past_service_life: ['replace', 'new', 'extinguisher'],
  damaged: ['replace', 'repair'],
  low_pressure: ['recharge'],
  seal_or_pin: ['seal', 'pin'],
  illegible_label: ['label', 'tag'],
  blocked: ['relocat', 'sign'],
  wrong_location: ['relocat', 'mount', 'bracket'],
  other: [],
};

/** Suggests the price list item that best matches a deficiency. The office always confirms the line. */
export function suggestPriceItem<T extends PriceItemLike>(type: DeficiencyType, items: T[]): T | null {
  let best: { item: T; score: number } | null = null;
  for (const item of items) {
    const name = item.name.toLowerCase();
    const score = KEYWORDS[type].reduce(
      (sum, word, i) => sum + (name.includes(word) ? KEYWORDS[type].length - i : 0),
      0,
    );
    if (score > 0 && (!best || score > best.score)) best = { item, score };
  }
  return best?.item ?? null;
}

export const formatMoney = (cents: number, currency = 'USD'): string =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
