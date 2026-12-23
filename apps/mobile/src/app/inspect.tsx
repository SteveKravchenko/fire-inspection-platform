import { useState } from 'react';
import { CHECKLISTS, SERVICE_LABELS, type RecordableService } from '@fip/core';
import { router, useLocalSearchParams } from 'expo-router';
import { Pressable, View } from 'react-native';
import { place } from '../lib/format';
import { newId, useLive, useRecord } from '../lib/session';
import { Icon } from '../ui/icon';
import { Button, Card, Field, goBack, Loading, Screen, T, TAP } from '../ui/kit';
import { useTheme } from '../ui/theme';

export default function Inspect() {
  const theme = useTheme();
  const record = useRecord();
  const {
    unit: unitId,
    visit,
    service,
  } = useLocalSearchParams<{ unit: string; visit?: string; service: RecordableService }>();
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const [note, setNote] = useState('');
  const unit = useLive(`unit ${unitId}`, (store) => store.unit(unitId));
  if (!unit) return <Loading />;
  const items = CHECKLISTS[service];
  const save = async () => {
    const inspectionId = newId();
    await record([
      {
        type: 'inspection.record',
        payload: {
          inspectionId,
          unitId,
          visitId: visit ?? null,
          service,
          items: items.map(({ key }) => ({ key, passed: !failed.has(key) })),
          note,
        },
      },
    ]);
    if (failed.size === 0) return goBack();
    router.replace({
      pathname: '/deficiency/new',
      params: {
        unit: unitId,
        inspection: inspectionId,
        service,
        failed: [...failed].join(','),
        ...(visit ? { visit } : {}),
      },
    });
  };
  return (
    <Screen
      title={SERVICE_LABELS[service]}
      footer={
        <Button kind="primary" icon={failed.size ? undefined : 'check'} onPress={save}>
          {failed.size ? `Save with ${failed.size} failed` : 'All passed'}
        </Button>
      }
    >
      <View>
        <T as="code">{unit.tagCode ?? 'No tag'}</T>
        <T tone="ink2">{place(unit)}</T>
      </View>
      <T>Tap anything that fails. The rest is saved as passed.</T>
      <Card style={{ padding: 0, gap: 0 }}>
        {items.map(({ key, label }, i) => {
          const bad = failed.has(key);
          return (
            <Pressable
              key={key}
              role="switch"
              aria-checked={bad}
              aria-label={`${label}: failed`}
              onPress={() => {
                const next = new Set(failed);
                if (!next.delete(key)) next.add(key);
                setFailed(next);
              }}
              style={{
                minHeight: TAP + 4,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                padding: 14,
                backgroundColor: bad ? theme.overdueWash : theme.paper,
                borderTopWidth: i ? theme.border : 0,
                borderColor: theme.line,
              }}
            >
              <T as={bad ? 'strong' : 'body'} style={{ flex: 1 }}>
                {label}
              </T>
              <Icon name={bad ? 'cross' : 'check'} color={bad ? theme.overdue : theme.ok} />
              <T as="strong" tone={bad ? 'overdue' : 'ok'} style={{ width: 62 }}>
                {bad ? 'Failed' : 'Passed'}
              </T>
            </Pressable>
          );
        })}
      </Card>
      <Field label="Note" placeholder="Optional" value={note} onChangeText={setNote} multiline maxLength={2000} />
    </Screen>
  );
}
