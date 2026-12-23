import { groupBy, type SyncSite, type SyncVisit } from '@fip/core';
import { router } from 'expo-router';
import { Pressable, View } from 'react-native';
import { openDirections } from '../lib/directions';
import { needsWork } from '../lib/due';
import { count, dayLabel, time } from '../lib/format';
import { useLive, useSyncState } from '../lib/session';
import { Icon } from '../ui/icon';
import { Button, Card, IconButton, Loading, Notice, Row, Screen, T } from '../ui/kit';
import { SyncBadge } from '../ui/sync-badge';
import { useTheme } from '../ui/theme';

interface Stop {
  visit: SyncVisit;
  site: SyncSite;
  units: number;
  due: number;
}

export default function Route() {
  const { problem, updateSoon } = useSyncState();
  const route = useLive('route', async (store) => {
    const [account, today, visits, sites, units, last] = await Promise.all([
      store.account(),
      store.today(),
      store.visits(),
      store.sites(),
      store.units(),
      store.lastSyncAt(),
    ]);
    const at = groupBy(units, (unit) => unit.siteId);
    const stops = visits.flatMap((visit): Stop[] => {
      const site = sites.get(visit.siteId);
      const here = at.get(visit.siteId) ?? [];
      return site ? [{ visit, site, units: here.length, due: here.filter(needsWork).length }] : [];
    });
    // Work left over from earlier days belongs to today.
    const days = groupBy(stops, ({ visit }) => (visit.scheduledOn < today ? today : visit.scheduledOn));
    if (!days.has(today)) days.set(today, []);
    return { account, today, last, days: [...days].sort(([a], [b]) => a.localeCompare(b)) };
  });
  if (!route) return <Loading />;
  return (
    <Screen
      title="Route"
      back={false}
      action={
        <Row>
          <SyncBadge />
          <IconButton icon="menu" label="Settings" onPress={() => router.push('/settings')} />
        </Row>
      }
    >
      {problem === 'signed_out' && (
        <Notice kind="warning">
          <T>Your session has ended. You can keep working. Sign in again to send your work.</T>
          <Button onPress={() => router.push('/sign-in-again')}>Sign in again</Button>
        </Notice>
      )}
      {problem === 'update_required' && (
        <Notice kind="error">
          This version of the app is too old to send work. Update it from the store. Your work stays on this phone.
        </Notice>
      )}
      {updateSoon && <Notice kind="info">A new version of the app is ready. Update it when you have Wi-Fi.</Notice>}
      {!route.last && problem === 'offline' && (
        <Notice kind="warning">No connection yet. Your route is downloaded as soon as there is one.</Notice>
      )}
      {route.days.map(([date, stops]) => (
        <View key={date} style={{ gap: 10 }}>
          <T as="heading">{dayLabel(date, route.today)}</T>
          {stops.length === 0 && <T tone="ink2">{route.last ? 'No visits today.' : 'Getting your route.'}</T>}
          {stops.map((stop, i) => (
            <StopCard key={stop.visit.id} stop={stop} number={i + 1} today={route.today} />
          ))}
        </View>
      ))}
    </Screen>
  );
}

function StopCard({ stop: { visit, site, units, due }, number, today }: { stop: Stop; number: number; today: string }) {
  const theme = useTheme();
  const done = visit.status === 'submitted';
  const open = () => router.push({ pathname: '/visit/[id]', params: { id: visit.id } });
  return (
    <Card style={{ padding: 0, gap: 0 }}>
      <Pressable role="link" onPress={open} style={{ flexDirection: 'row', gap: 12, padding: 14 }}>
        <View
          style={{
            width: 38,
            height: 44,
            borderRadius: 3,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: done ? theme.okWash : theme.tag,
          }}
        >
          {done ? (
            <Icon name="check" color={theme.ok} />
          ) : (
            <T as="code" style={{ color: '#15181B', fontSize: 22 }}>
              {number}
            </T>
          )}
        </View>
        <View style={{ flex: 1, gap: 3 }}>
          <T as="heading">{site.name}</T>
          <T tone="ink2">{site.address}</T>
          {site.contacts[0] && (
            <T as="small">{[site.contacts[0].name, site.contacts[0].phone].filter(Boolean).join(', ')}</T>
          )}
          {site.accessNotes !== '' && <T as="small">{site.accessNotes}</T>}
          <T as="strong" style={{ marginTop: 4 }}>
            {done
              ? `Submitted ${time(visit.submittedAt!)}`
              : `${due} of ${count(units, 'unit')} due${visit.checkedInAt ? `, checked in ${time(visit.checkedInAt)}` : ''}`}
          </T>
          {!done && visit.scheduledOn < today && (
            <T as="small" tone="overdue">
              Planned for {dayLabel(visit.scheduledOn, today)}
            </T>
          )}
        </View>
      </Pressable>
      {!done && (
        <View style={{ padding: 12, paddingTop: 0 }}>
          <Button icon="directions" onPress={() => openDirections(site)}>
            Directions
          </Button>
        </View>
      )}
    </Card>
  );
}
