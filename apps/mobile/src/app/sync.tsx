import { useState } from 'react';
import {
  DEFICIENCY_LABELS,
  SERVICE_LABELS,
  type DeficiencyType,
  type OperationType,
  type RecordableService,
} from '@fip/core';
import type { QueuedOperation, SyncProblem } from '@fip/sync-client';
import { router } from 'expo-router';
import { View } from 'react-native';
import { count, size, time } from '../lib/format';
import { useLive, useSyncState, useWork } from '../lib/session';
import { confirm } from '../ui/confirm';
import { Button, Card, Field, Notice, Screen, T } from '../ui/kit';

const PROBLEMS: Record<SyncProblem, string> = {
  offline: 'No connection. Your work stays on this phone and is sent by itself when there is signal.',
  signed_out: 'Your session has ended. Sign in again to send your work.',
  update_required: 'This version of the app is too old to send work. Update it from the store.',
  server: 'The server did not take everything. The app tries again every minute.',
};
const NAMES: Record<OperationType, string> = {
  'visit.check_in': 'Check-in',
  'visit.check_out': 'Check-out',
  'visit.submit': 'Finished visit',
  'inspection.record': 'Inspection',
  'deficiency.record': 'Deficiency',
  'deficiency.fix': 'Repair',
  'unit.create': 'New unit',
  'unit.update': 'Changed unit',
  'unit.assign_tag': 'New tag',
  'unit.missing': 'Missing unit',
  'unit.swap': 'Swapped unit',
  'signature.capture': 'Signature',
};
const describe = ({ type, payload }: QueuedOperation): string => {
  if (type === 'inspection.record') return SERVICE_LABELS[payload.service as RecordableService];
  if (type === 'deficiency.record') return `Deficiency: ${DEFICIENCY_LABELS[payload.type as DeficiencyType]}`;
  const tag = payload.tagCode ?? (payload.newUnit as { tagCode?: string } | undefined)?.tagCode;
  return typeof tag === 'string' ? `${NAMES[type]} ${tag}` : NAMES[type];
};

export default function Sync() {
  const { store, engine } = useWork();
  const { running, problem } = useSyncState();
  const data = useLive('sync', async (local) => ({
    summary: await local.summary(),
    refused: await local.queue('rejected'),
  }));
  const summary = data?.summary;
  const again = async (fix?: { opId: string; tagCode: string }) => {
    await store.retryRejected(fix);
    void engine.sync();
  };
  return (
    <Screen
      title="Sync"
      footer={
        <Button kind="primary" icon="sync" busy={running} onPress={() => void engine.sync()}>
          {running ? 'Sending' : 'Sync now'}
        </Button>
      }
    >
      {problem && !running && <Notice kind={problem === 'offline' ? 'info' : 'warning'}>{PROBLEMS[problem]}</Notice>}
      {problem === 'signed_out' && <Button onPress={() => router.push('/sign-in-again')}>Sign in again</Button>}
      {summary && (
        <Card>
          <T as="heading">
            {summary.waiting + summary.files + summary.rejected === 0 ? 'Everything is sent' : 'Waiting to be sent'}
          </T>
          {summary.waiting > 0 && <T>{count(summary.waiting, 'record')}</T>}
          {summary.files > 0 && (
            <T>{`${count(summary.files, 'photo or signature', 'photos and signatures')}, ${size(summary.fileBytes)}`}</T>
          )}
          <T as="small">{summary.lastSyncAt ? `Last synced ${time(summary.lastSyncAt)}` : 'Not synced yet'}</T>
        </Card>
      )}
      {data && data.refused.length > 0 && (
        <View style={{ gap: 10 }}>
          <T as="heading">Refused by the server</T>
          <T>These are still on this phone. Correct them or delete them.</T>
          {data.refused.map((op) => (
            <Refused key={op.opId} op={op} onRetry={again} onDelete={() => store.discard(op.opId)} />
          ))}
        </View>
      )}
      {summary && (
        <Card>
          <T as="heading">Stored on this phone</T>
          <T>{`${count(summary.visits, 'visit')} of the coming week`}</T>
          <T>{`${count(summary.sites, 'site')} with ${count(summary.units, 'unit')}`}</T>
        </Card>
      )}
    </Screen>
  );
}

function Refused({
  op,
  onRetry,
  onDelete,
}: {
  op: QueuedOperation;
  onRetry: (fix?: { opId: string; tagCode: string }) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [tag, setTag] = useState('');
  return (
    <Card>
      <T as="strong">{describe(op)}</T>
      <T as="small">{`Recorded ${new Date(op.deviceTime).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time(op.deviceTime)}`}</T>
      <T tone="overdue">{op.reason ?? ''}</T>
      {op.code === 'tag_in_use' ? (
        <>
          <Field
            label="Use another tag"
            value={tag}
            onChangeText={setTag}
            autoCapitalize="characters"
            autoCorrect={false}
          />
          <Button onPress={() => onRetry({ opId: op.opId, tagCode: tag.trim() })} disabled={!tag.trim()}>
            Send with this tag
          </Button>
        </>
      ) : (
        <Button onPress={() => onRetry()}>Try again</Button>
      )}
      <Button
        kind="danger"
        onPress={async () => {
          if (
            await confirm(
              'Delete this record?',
              `${describe(op)} never reached the office. Deleting it cannot be undone.`,
              'Delete',
            )
          )
            await onDelete();
        }}
      >
        Delete
      </Button>
    </Card>
  );
}
