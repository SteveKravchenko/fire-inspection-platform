import { useState } from 'react';
import { localDate, SERVICE_LABELS } from '@fip/core';
import type { UnitState } from '@fip/sync-client';
import { Accuracy, getCurrentPositionAsync, requestForegroundPermissionsAsync } from 'expo-location';
import { router, useLocalSearchParams } from 'expo-router';
import { FlatList, Linking, View } from 'react-native';
import { openDirections } from '../../lib/directions';
import { mainService, needsWork } from '../../lib/due';
import { count, place, time } from '../../lib/format';
import { useLive, useRecord } from '../../lib/session';
import {
  Button,
  Choice,
  Code,
  Field,
  LinkRow,
  Loading,
  Notice,
  Row,
  Screen,
  T,
  UnitPill,
  WaitingPill,
} from '../../ui/kit';

/** Where the phone is, or null. Checking in never waits long for it and never fails because of it. */
async function whereAmI(): Promise<{ lat: number | null; lng: number | null }> {
  const nowhere = { lat: null, lng: null };
  try {
    if (!(await requestForegroundPermissionsAsync()).granted) return nowhere;
    const found = await Promise.race([
      getCurrentPositionAsync({ accuracy: Accuracy.Balanced }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
    ]);
    return found ? { lat: found.coords.latitude, lng: found.coords.longitude } : nowhere;
  } catch {
    return nowhere;
  }
}

type Filter = 'due' | 'all' | 'done';
export default function Visit() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const record = useRecord();
  const [filter, setFilter] = useState<Filter>('due');
  const [search, setSearch] = useState('');
  const data = useLive(`visit ${id}`, async (store) => {
    const visit = await store.visit(id);
    if (!visit) return null;
    const [site, units, today, unsent, account] = await Promise.all([
      store.site(visit.siteId),
      store.units(visit.siteId),
      store.today(),
      store.unsentIds(),
      store.account(),
    ]);
    const done = new Set<string>();
    for (const inspection of await store.inspectionsAt(visit.siteId))
      if (localDate(inspection.performedAt, account!.company.timezone) === today) done.add(inspection.unitId);
    return { visit, site, units, today, unsent, done };
  });
  if (data === undefined) return <Loading />;
  if (!data?.site)
    return (
      <Screen title="Visit">
        <Notice kind="info">This visit is no longer on your route. Work you already recorded is still sent.</Notice>
      </Screen>
    );
  const { visit, site, units, today, unsent, done } = data;
  const due = units.filter(needsWork);
  const words = search.trim().toLowerCase();
  const shown = units
    .filter(
      (unit) =>
        words ||
        filter === 'all' ||
        (filter === 'due' ? needsWork(unit) || unit.status === 'missing' : done.has(unit.id)),
    )
    .filter((unit) => !words || `${unit.tagCode ?? ''} ${place(unit)} ${unit.serial}`.toLowerCase().includes(words));
  const active = visit.status === 'in_progress';
  const row = (unit: UnitState) => (
    <LinkRow onPress={() => router.push({ pathname: '/unit/[id]', params: { id: unit.id, visit: id } })}>
      <Row wrap>
        <Code>{unit.tagCode}</Code>
        <UnitPill unit={unit} />
        {unsent.has(unit.id) && <WaitingPill />}
      </Row>
      <T>{place(unit)}</T>
      {needsWork(unit) && <T as="small">{SERVICE_LABELS[mainService(unit, today)]}</T>}
      {unit.openDeficiencies > 0 && (
        <T as="small" tone="overdue">
          {count(unit.openDeficiencies, 'open deficiency', 'open deficiencies')}
        </T>
      )}
    </LinkRow>
  );
  return (
    <Screen
      title={site.name}
      scroll={false}
      footer={
        visit.status === 'submitted' ? undefined : active ? (
          <Row>
            <View style={{ flex: 1 }}>
              <Button onPress={() => router.push({ pathname: '/visit/sign', params: { id } })}>Finish visit</Button>
            </View>
            <View style={{ flex: 1.4 }}>
              <Button
                kind="primary"
                icon="scan"
                onPress={() => router.push({ pathname: '/scan', params: { visit: id } })}
              >
                Scan units
              </Button>
            </View>
          </Row>
        ) : (
          <Button
            kind="primary"
            onPress={async () => record([{ type: 'visit.check_in', payload: { visitId: id, ...(await whereAmI()) } }])}
          >
            Check in
          </Button>
        )
      }
    >
      <FlatList
        data={shown}
        keyExtractor={(unit) => unit.id}
        renderItem={({ item }) => row(item)}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={12}
        ListHeaderComponent={
          <View style={{ padding: 16, paddingTop: 4, gap: 14 }}>
            <View style={{ gap: 2 }}>
              <T tone="ink2">{site.customerName}</T>
              <T>{site.address}</T>
              {site.hours !== '' && <T as="small">Open {site.hours}</T>}
            </View>
            {site.accessNotes !== '' && <Notice kind="info">{site.accessNotes}</Notice>}
            {visit.notes !== '' && <Notice kind="info">{`From the office: ${visit.notes}`}</Notice>}
            <Row wrap>
              <Button icon="directions" onPress={() => openDirections(site)}>
                Directions
              </Button>
              {site.contacts
                .filter((contact) => contact.phone)
                .slice(0, 2)
                .map((contact) => (
                  <Button
                    key={contact.email}
                    icon="phone"
                    onPress={() => Linking.openURL(`tel:${contact.phone.replaceAll(/[^+\d]/g, '')}`)}
                  >
                    {contact.name}
                  </Button>
                ))}
            </Row>
            {visit.status === 'submitted' && (
              <Notice kind="ok">{`Submitted ${time(visit.submittedAt!)}. The report is emailed once this phone has synced.`}</Notice>
            )}
            {active && visit.checkedInAt && <T as="small">Checked in {time(visit.checkedInAt)}</T>}
            <Choice
              label="Units"
              options={[
                ['due', `To do ${due.length}`],
                ['done', `Done today ${done.size}`],
                ['all', `All ${units.length}`],
              ]}
              value={words ? null : filter}
              onChange={setFilter}
            />
            <Field
              label="Find a unit"
              placeholder="Tag, place or serial"
              value={search}
              onChangeText={setSearch}
              autoCorrect={false}
            />
            {shown.length === 0 && (
              <T tone="ink2">
                {words
                  ? 'No unit here matches.'
                  : filter === 'due'
                    ? units.length
                      ? 'Every unit here is up to date.'
                      : 'No units here yet. Add the first one.'
                    : 'Nothing here yet.'}
              </T>
            )}
          </View>
        }
        ListFooterComponent={
          <View style={{ padding: 16 }}>
            <Button
              icon="plus"
              onPress={() => router.push({ pathname: '/unit/form', params: { site: site.id, visit: id } })}
            >
              Add a unit
            </Button>
          </View>
        }
      />
    </Screen>
  );
}
