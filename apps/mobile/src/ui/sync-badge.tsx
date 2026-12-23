import { router } from 'expo-router';
import { Pressable } from 'react-native';
import { count } from '../lib/format';
import { useLive, useSyncState } from '../lib/session';
import { Icon, type IconName } from './icon';
import { T, TAP } from './kit';
import { useTheme, type Theme } from './theme';

/** Always visible on the first screen: whether everything on this phone has reached the office. */
export function SyncBadge() {
  const theme = useTheme();
  const { running, problem } = useSyncState();
  const summary = useLive('summary', (store) => store.summary());
  if (!summary) return null;
  const open = summary.waiting + summary.files;
  const [icon, tone, text]: [IconName, keyof Theme, string] = summary.rejected
    ? ['warning', 'overdue', `${count(summary.rejected, 'item')} refused`]
    : problem === 'signed_out'
      ? ['warning', 'overdue', 'Sign in again']
      : running
        ? ['sync', 'info', 'Sending']
        : open
          ? ['sync', 'info', `${open} to send`]
          : ['check', 'ok', 'All sent'];
  return (
    <Pressable
      role="link"
      aria-label={`Sync: ${text}`}
      onPress={() => router.push('/sync')}
      style={{ minHeight: TAP, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 6 }}
    >
      <Icon name={icon} size={18} color={theme[tone] as string} />
      <T as="strong" style={{ color: theme[tone] as string, fontSize: 15 }}>
        {text}
      </T>
    </Pressable>
  );
}
