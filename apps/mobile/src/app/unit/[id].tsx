import { useState } from 'react';
import { DEFICIENCY_LABELS, dueStatus, localDate, RECORDABLE_SERVICES, SERVICE_LABELS, TYPE_LABELS } from '@fip/core';
import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { mainService, needsWork } from '../../lib/due';
import { fullDate, monthYear, place, time } from '../../lib/format';
import { useLive } from '../../lib/session';
import {
  Button,
  Card,
  DuePill,
  Grow,
  Loading,
  Notice,
  ResultPill,
  Row,
  Screen,
  T,
  UnitPill,
  WaitingPill,
} from '../../ui/kit';

export default function Unit() {
  const { id, visit } = useLocalSearchParams<{ id: string; visit?: string }>();
  const [others, setOthers] = useState(false);
  const data = useLive(`unit ${id}`, async (store) => {
    const unit = await store.unit(id);
    if (!unit) return null;
    const [site, deficiencies, inspections, today, unsent, account] = await Promise.all([
      store.site(unit.siteId),
      store.deficiencies(id),
      store.inspections(id),
      store.today(),
      store.unsentIds(),
      store.account(),
    ]);
    return { unit, site, deficiencies, inspections, today, unsent, zone: account?.company.timezone ?? 'UTC' };
  });
  if (data === undefined) return <Loading />;
  if (data === null)
    return (
      <Screen title="Unit">
        <Notice kind="warning">
          This unit is not on this phone any more. If the server refused it, you find it under Sync.
        </Notice>
        <Button onPress={() => router.push('/sync')}>Open sync</Button>
      </Screen>
    );
  const { unit, site, deficiencies, inspections, today, unsent, zone } = data;
  const params = { unit: id, ...(visit ? { visit } : {}) };
  const main = mainService(unit, today);
  const inspect = (service: string) => router.push({ pathname: '/inspect', params: { ...params, service } });
  const facts = [
    TYPE_LABELS[unit.type],
    [unit.size, unit.rating].filter(Boolean).join(', '),
    [unit.manufacturer, unit.serial && `serial ${unit.serial}`].filter(Boolean).join(', '),
    unit.manufacturedOn && `Made ${monthYear(unit.manufacturedOn)}`,
  ].filter(Boolean);
  return (
    <Screen
      title={unit.tagCode ?? 'Unit without a tag'}
      action={
        <View style={{ alignSelf: 'center' }}>
          <UnitPill unit={unit} />
        </View>
      }
      footer={
        unit.status === 'removed' ? undefined : (
          <Button
            kind={needsWork(unit) || unit.status === 'missing' ? 'primary' : 'secondary'}
            onPress={() => inspect(main)}
          >
            {`Start ${SERVICE_LABELS[main].toLowerCase()}`}
          </Button>
        )
      }
    >
      <Card>
        <T as="heading">{place(unit)}</T>
        <T tone="ink2">{site?.name ?? ''}</T>
        {facts.map((fact) => (
          <T key={fact as string}>{fact}</T>
        ))}
      </Card>
      {unit.status === 'missing' && (
        <Notice kind="warning">Marked missing. An inspection puts it back in service.</Notice>
      )}
      {unit.due.length > 0 && (
        <Card>
          <T as="heading">Due</T>
          {[...unit.due]
            .sort((a, b) => (a.dueOn ?? '').localeCompare(b.dueOn ?? ''))
            .map((due) => (
              <Row key={due.service}>
                <Grow>
                  <T as="strong">{SERVICE_LABELS[due.service]}</T>
                  <T as="small">{due.dueOn ? fullDate(due.dueOn) : 'Needs the date it was made or last done'}</T>
                </Grow>
                <DuePill status={dueStatus(due, today)} />
              </Row>
            ))}
        </Card>
      )}
      {deficiencies.map((deficiency) => (
        <Card key={deficiency.id}>
          <Row wrap>
            <T as="heading">{DEFICIENCY_LABELS[deficiency.type]}</T>
            {unsent.has(deficiency.id) && <WaitingPill />}
          </Row>
          {deficiency.note !== '' && <T>{deficiency.note}</T>}
          <T as="small">
            {`Found ${fullDate(localDate(deficiency.recordedAt, zone))}`}
            {deficiency.status === 'approved'
              ? '. The customer approved the repair.'
              : deficiency.status === 'quoted'
                ? '. Quote sent.'
                : ''}
          </T>
          <Button
            icon="check"
            onPress={() => router.push({ pathname: '/deficiency/fix', params: { id: deficiency.id, unit: id } })}
          >
            Fixed on site
          </Button>
        </Card>
      ))}
      <View style={{ gap: 10 }}>
        <Button icon="warning" onPress={() => router.push({ pathname: '/deficiency/new', params })}>
          Report a deficiency
        </Button>
        {unit.status === 'in_service' && (
          <Button
            icon="cross"
            onPress={() => router.push({ pathname: '/deficiency/new', params: { ...params, missing: '1' } })}
          >
            Unit is missing
          </Button>
        )}
        <Button
          onPress={() => router.push({ pathname: '/unit/form', params: { ...params, swap: '1', site: unit.siteId } })}
        >
          Swap for another unit
        </Button>
        <Button onPress={() => router.push({ pathname: '/unit/form', params: { ...params, site: unit.siteId } })}>
          Move or edit
        </Button>
        <Button onPress={() => router.push({ pathname: '/unit/tag', params: { id } })}>
          {unit.tagCode ? 'Attach a new tag' : 'Attach a tag'}
        </Button>
        <Button onPress={() => setOthers(!others)}>Record other work</Button>
        {others &&
          RECORDABLE_SERVICES.filter((service) => service !== main).map((service) => (
            <Button key={service} icon="next" onPress={() => inspect(service)}>
              {SERVICE_LABELS[service]}
            </Button>
          ))}
      </View>
      {inspections.length > 0 && (
        <Card>
          <T as="heading">History</T>
          {inspections.map((inspection) => (
            <Row key={inspection.id}>
              <Grow>
                <T as="strong">{SERVICE_LABELS[inspection.service]}</T>
                <T as="small">{`${fullDate(localDate(inspection.performedAt, zone))}, ${time(inspection.performedAt)}, ${inspection.technicianName}`}</T>
                {unsent.has(inspection.id) && <WaitingPill />}
              </Grow>
              <ResultPill passed={inspection.passed} />
            </Row>
          ))}
        </Card>
      )}
    </Screen>
  );
}
