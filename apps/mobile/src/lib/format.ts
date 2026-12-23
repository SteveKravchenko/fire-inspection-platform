import { addDays } from '@fip/core';

const day = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const full = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const month = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const at = (date: string) => new Date(`${date}T00:00:00Z`);

export const dayLabel = (date: string, today: string) => {
  const name = day.format(at(date));
  if (date === today) return `Today, ${name}`;
  return date === addDays(today, 1) ? `Tomorrow, ${name}` : name;
};
export const fullDate = (date: string) => full.format(at(date));
export const monthYear = (date: string) => month.format(at(date));
export const time = (instant: string) => clock.format(new Date(instant));
export const place = (unit: { building: string; floor: string; room: string; spot: string }) =>
  [unit.building, unit.floor && `Floor ${unit.floor}`, unit.room, unit.spot].filter(Boolean).join(', ') ||
  'No location yet';
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const size = (bytes: number) =>
  bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
