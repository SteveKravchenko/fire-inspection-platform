import Svg, { Circle, Path } from 'react-native-svg';

const PATHS = {
  check: 'M4 12.5l5.5 5.5L20 6.5',
  cross: 'M6 6l12 12M18 6L6 18',
  warning: 'M12 3.5L22 20.5H2zM12 10v5M12 17.6v.4',
  clock: 'M12 7v5.5l3.5 2',
  info: 'M12 11v6M12 7v.4',
  back: 'M15 4l-8 8 8 8',
  next: 'M9 4l8 8-8 8',
  plus: 'M12 4v16M4 12h16',
  minus: 'M4 12h16',
  scan: 'M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5M7 8v8M10.5 8v8M14 8v8M17 8v8',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3z',
  sync: 'M20 11A8 8 0 0 0 5.5 7L3 9.5M3 4v5.5h5.5M4 13a8 8 0 0 0 14.5 4L21 14.5M21 20v-5.5h-5.5',
  directions: 'M12 2.5L21.5 12 12 21.5 2.5 12zM9 15v-4h6M13 8.5l2.5 2.5L13 13.5',
  phone: 'M5 3h4l2 5-2.5 2a12 12 0 0 0 5.5 5.5l2-2.5 5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 5a2 2 0 0 1 2-2z',
  menu: 'M4 6.5h16M4 12h16M4 17.5h16',
  lock: 'M5 11h14v10H5zM8 11V7.5a4 4 0 0 1 8 0V11',
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 22, color }: { name: IconName; size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      {(name === 'clock' || name === 'info') && (
        <Circle cx={12} cy={12} r={9} stroke={color} strokeWidth={2.2} fill="none" />
      )}
      {name === 'camera' && <Circle cx={12} cy={13} r={3.6} stroke={color} strokeWidth={2.2} fill="none" />}
      <Path d={PATHS[name]} stroke={color} strokeWidth={2.2} fill="none" strokeLinecap="square" />
    </Svg>
  );
}
