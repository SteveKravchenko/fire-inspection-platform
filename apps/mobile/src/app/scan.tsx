import { useState } from 'react';
import { CHECKLISTS, SERVICE_LABELS } from '@fip/core';
import { router, useLocalSearchParams } from 'expo-router';
import { ScrollView, View } from 'react-native';
import { mainService, needsWork } from '../lib/due';
import { place } from '../lib/format';
import { newId, useLive, useRecord, useWork } from '../lib/session';
import { Button, Card, Code, LinkRow, Loading, Notice, Row, Screen, T, UnitPill } from '../ui/kit';
import { Scanner } from '../ui/scanner';

/** The camera stays on while the technician walks the building: scan, tap “All passed”, scan the next one. */
export default function Scan() {
  const { visit: visitId } = useLocalSearchParams<{ visit: string }>();
  const { store } = useWork();
  const record = useRecord();
  const [found, setFound] = useState<{ unitId: string } | { unknown: string } | null>(null);
  const [saved, setSaved] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const unitId = found && 'unitId' in found ? found.unitId : null;
  const data = useLive(`scan ${visitId} ${unitId}`, async (local) => {
    const [visit, today, unit] = await Promise.all([
      local.visit(visitId),
      local.today(),
      unitId ? local.unit(unitId) : null,
    ]);
    const units = visit ? await local.units(visit.siteId) : [];
    return {
      visit,
      today,
      unit,
      untagged: units.filter((other) => !other.tagCode),
      left: units.filter(needsWork).length,
    };
  });
  const onCode = async (code: string) => {
    const unit = await store.unitByTag(code);
    setPicking(false);
    setFound(unit ? { unitId: unit.id } : { unknown: code });
  };
  const siteId = data?.visit?.siteId;
  const unit = data?.unit;
  const service = unit && data ? mainService(unit, data.today) : 'monthly';
  const elsewhere = unit && siteId && unit.siteId !== siteId;
  const justSaved = unit && saved.includes(unit.id);
  return (
    <Screen title="Scan units" scroll={false}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 14 }}>
        <Scanner onCode={onCode} />
        {data && (
          <T as="strong" role="status">
            {data.left === 0 ? 'Every unit here is up to date' : `${data.left} to do here`}
            {saved.length > 0 ? `, ${saved.length} done in this round` : ''}
          </T>
        )}
        {!data && <Loading />}
        {unit && (
          <Card>
            <Row wrap>
              <Code>{unit.tagCode}</Code>
              <UnitPill unit={unit} />
            </Row>
            <T>{place(unit)}</T>
            {elsewhere && <Notice kind="warning">This unit belongs to another site. Open it to see where.</Notice>}
            {justSaved ? (
              <Notice kind="ok">Saved. Scan the next unit.</Notice>
            ) : (
              <>
                <T as="strong">{SERVICE_LABELS[service]}</T>
                <Button
                  kind="primary"
                  icon="check"
                  onPress={async () => {
                    await record([
                      {
                        type: 'inspection.record',
                        payload: {
                          inspectionId: newId(),
                          unitId: unit.id,
                          visitId,
                          service,
                          items: CHECKLISTS[service].map(({ key }) => ({ key, passed: true })),
                        },
                      },
                    ]);
                    setSaved([...saved, unit.id]);
                  }}
                >
                  All passed
                </Button>
                <Button
                  onPress={() =>
                    router.push({ pathname: '/inspect', params: { unit: unit.id, visit: visitId, service } })
                  }
                >
                  Something failed
                </Button>
              </>
            )}
            <Button onPress={() => router.push({ pathname: '/unit/[id]', params: { id: unit.id, visit: visitId } })}>
              Open unit
            </Button>
          </Card>
        )}
        {found && 'unknown' in found && siteId && (
          <Card>
            <T as="heading">{`Tag ${found.unknown} is not on a unit yet`}</T>
            <Button
              icon="plus"
              onPress={() =>
                router.push({ pathname: '/unit/form', params: { site: siteId, visit: visitId, tag: found.unknown } })
              }
            >
              Add a unit with this tag
            </Button>
            {data.untagged.length > 0 && (
              <Button onPress={() => setPicking(!picking)}>Put it on a unit without a tag</Button>
            )}
            {picking && (
              <View>
                {data.untagged.map((other) => (
                  <LinkRow
                    key={other.id}
                    onPress={async () => {
                      await record([
                        { type: 'unit.assign_tag', payload: { unitId: other.id, tagCode: found.unknown } },
                      ]);
                      setPicking(false);
                      setFound({ unitId: other.id });
                    }}
                  >
                    <T>{place(other)}</T>
                  </LinkRow>
                ))}
              </View>
            )}
          </Card>
        )}
        {!found && <T tone="ink2">Hold the camera over a tag. You can also pick a unit from the list of the site.</T>}
      </ScrollView>
    </Screen>
  );
}
