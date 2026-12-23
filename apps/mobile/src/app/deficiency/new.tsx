import { useState } from 'react';
import {
  checklistLabel,
  DEFICIENCY_LABELS,
  DEFICIENCY_TYPES,
  type DeficiencyType,
  type RecordableService,
  type Severity,
} from '@fip/core';
import { useLocalSearchParams } from 'expo-router';
import { place } from '../../lib/format';
import { newId, useLive, useRecord } from '../../lib/session';
import { Button, Choice, Field, goBack, Loading, Notice, Screen, T } from '../../ui/kit';
import { PhotoPicker, type Photo } from '../../ui/photos';

/** What usually is wrong when this line of the checklist fails. */
const LIKELY: Record<string, DeficiencyType> = {
  location: 'wrong_location',
  access: 'blocked',
  seals: 'seal_or_pin',
  pull_pin: 'seal_or_pin',
  tamper_seal: 'seal_or_pin',
  condition: 'damaged',
  hose_nozzle: 'damaged',
  gauge: 'low_pressure',
  fullness: 'low_pressure',
  weight_pressure: 'low_pressure',
  instructions: 'illegible_label',
};
const TYPES = DEFICIENCY_TYPES.filter((type) => type !== 'missing').map(
  (type) => [type, DEFICIENCY_LABELS[type]] as const,
);

export default function NewDeficiency() {
  const {
    unit: unitId,
    visit,
    inspection,
    service = 'annual',
    failed = '',
    missing,
  } = useLocalSearchParams<{
    unit: string;
    visit?: string;
    inspection?: string;
    service?: RecordableService;
    failed?: string;
    missing?: string;
  }>();
  const record = useRecord();
  const lines = failed.split(',').filter(Boolean);
  const [type, setType] = useState<DeficiencyType | null>(lines.map((key) => LIKELY[key]).find(Boolean) ?? null);
  const [severity, setSeverity] = useState<Severity>('medium');
  const [note, setNote] = useState(() =>
    lines
      .map((key) => checklistLabel(service, key))
      .map((label) => `Failed: ${label}`)
      .join('\n'),
  );
  const [photos, setPhotos] = useState<Photo[]>([]);
  const unit = useLive(`unit ${unitId}`, (store) => store.unit(unitId));
  if (!unit) return <Loading />;
  const save = async () => {
    const common = {
      deficiencyId: newId(),
      unitId,
      visitId: visit ?? null,
      note,
      photoIds: photos.map((photo) => photo.file.id),
    };
    await record(
      [
        missing
          ? { type: 'unit.missing', payload: common }
          : {
              type: 'deficiency.record',
              payload: { ...common, inspectionId: inspection ?? null, type: type!, severity },
            },
      ],
      photos.map((photo) => photo.file),
    );
    goBack();
  };
  return (
    <Screen
      title={missing ? 'Unit is missing' : 'Deficiency'}
      footer={
        <Button kind="primary" onPress={save} disabled={!missing && !type}>
          {missing ? 'Mark as missing' : 'Save deficiency'}
        </Button>
      }
    >
      <T>
        {unit.tagCode ?? 'No tag'}, {place(unit)}
      </T>
      {inspection && (
        <Notice kind="info">
          The inspection is saved. Describe what is wrong, so the office can quote the repair.
        </Notice>
      )}
      {!missing && (
        <>
          <Choice label="What is wrong" options={TYPES} value={type} onChange={setType} />
          <Choice
            label="How serious"
            options={[
              ['low', 'Low'],
              ['medium', 'Medium'],
              ['high', 'High'],
            ]}
            value={severity}
            onChange={setSeverity}
          />
        </>
      )}
      <Field label="Note" value={note} onChangeText={setNote} multiline maxLength={2000} />
      <PhotoPicker label={missing ? 'Photo of the empty place' : 'Take a photo'} photos={photos} onChange={setPhotos} />
    </Screen>
  );
}
