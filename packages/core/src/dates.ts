/** Calendar dates are 'YYYY-MM-DD' strings, so due dates never shift with the server's or the phone's time zone. */
export type IsoDate = string;

const parse = (date: IsoDate): [number, number, number] => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new RangeError(`Not a calendar date: ${date}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
};
const toUtc = (date: IsoDate) => {
  const [y, m, d] = parse(date);
  return Date.UTC(y, m - 1, d);
};
const format = (ms: number): IsoDate => new Date(ms).toISOString().slice(0, 10);

export const addDays = (date: IsoDate, days: number): IsoDate => format(toUtc(date) + days * 86_400_000);

/** Adds months and clamps to the last day of the month: 31 January + 1 month = 28 or 29 February. */
export function addMonths(date: IsoDate, months: number): IsoDate {
  const [y, m, d] = parse(date);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return format(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last)));
}

export const daysBetween = (from: IsoDate, to: IsoDate): number => Math.round((toUtc(to) - toUtc(from)) / 86_400_000);

export const maxDate = (...dates: (IsoDate | null | undefined)[]): IsoDate | null =>
  dates.reduce<IsoDate | null>((best, date) => (date && (!best || date > best) ? date : best), null);

/** The calendar date of an instant in a company's time zone. */
export function localDate(instant: Date | string | number, timeZone: string): IsoDate {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function isCalendarDate(value: string): boolean {
  try {
    return format(toUtc(value)) === value;
  } catch {
    return false;
  }
}
