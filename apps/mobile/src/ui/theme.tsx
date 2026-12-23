import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { secrets } from '../lib/device';

/** The colors of the web app. Yellow is the service tag: it marks the next thing to do, never a state. */
const standard = {
  ground: '#EEF1F1',
  paper: '#FFFFFF',
  ink: '#15181B',
  ink2: '#454E56',
  ink3: '#626C74',
  line: '#D6DCDE',
  edge: '#7D878E',
  tag: '#FFD02E',
  tagWash: '#FFF6D1',
  overdue: '#A01C10',
  overdueWash: '#FCEBE9',
  due: '#7A5200',
  dueWash: '#FDF2D9',
  info: '#45419C',
  infoWash: '#EEEDF9',
  ok: '#17633F',
  okWash: '#E4F3EC',
  border: 1,
};
export type Theme = typeof standard;
/** For bright sun: black on white, no grey, thick lines. */
const sunlight: Theme = {
  ground: '#FFFFFF',
  paper: '#FFFFFF',
  ink: '#000000',
  ink2: '#000000',
  ink3: '#1F1F1F',
  line: '#000000',
  edge: '#000000',
  tag: '#FFD400',
  tagWash: '#FFFFFF',
  overdue: '#8F0000',
  overdueWash: '#FFFFFF',
  due: '#573A00',
  dueWash: '#FFFFFF',
  info: '#26218A',
  infoWash: '#FFFFFF',
  ok: '#00472A',
  okWash: '#FFFFFF',
  border: 2,
};
const ThemeContext = createContext({ theme: standard, sun: false, setSun: (_on: boolean): void => undefined });
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [sun, set] = useState(false);
  useEffect(() => {
    secrets.get('sunlight').then(
      (value) => set(value === 'on'),
      () => undefined,
    );
  }, []);
  const setSun = useCallback((on: boolean) => {
    set(on);
    void secrets.set('sunlight', on ? 'on' : 'off');
  }, []);
  const value = useMemo(() => ({ theme: sun ? sunlight : standard, sun, setSun }), [sun, setSun]);
  return <ThemeContext value={value}>{children}</ThemeContext>;
}
export const useTheme = () => use(ThemeContext).theme;
export const useSunlight = () => use(ThemeContext);
