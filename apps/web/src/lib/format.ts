import { addDays, formatMoney } from '@fip/core';

export const money = formatMoney;
const day = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const at = (date: string) => new Date(`${date}T00:00:00Z`);
/** A calendar date such as a due date. It has no time zone, so it never shifts by a day. */
export const date = (value: string | null | undefined) => (value ? day.format(at(value)) : 'Unknown');
export const shortDay = (value: string) => weekday.format(at(value));
export const dateTime = (value: string | null | undefined, timeZone?: string) =>
  value
    ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(value))
    : 'Never';
export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
export const place = (u: { building: string; floor: string; room: string; spot: string }) =>
  [u.building, u.floor && `Floor ${u.floor}`, u.room, u.spot].filter(Boolean).join(', ') || 'No location';
/** The Monday of a date's week. */
export const weekStart = (value: string) => addDays(value, -((at(value).getUTCDay() + 6) % 7));
export const humanize = (value: string) => {
  const text = value.replaceAll(/[._]/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};
