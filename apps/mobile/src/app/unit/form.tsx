import { useState } from 'react';
import {
  EXTINGUISHER_TYPES,
  isCalendarDate,
  TYPE_LABELS,
  unitFields,
  type ExtinguisherType,
  type UnitFields,
} from '@fip/core';
import type { UnitState } from '@fip/sync-client';
import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { place } from '../../lib/format';
import { newId, useLive, useRecord, useWork } from '../../lib/session';
import { Button, Choice, Field, goBack, Grow, Loading, Notice, Row, Screen, T } from '../../ui/kit';
import { PhotoPicker, type Photo } from '../../ui/photos';
import { Scanner } from '../../ui/scanner';

const TYPES = EXTINGUISHER_TYPES.map((type) => [type, TYPE_LABELS[type]] as const);
const EMPTY: UnitFields = {
  type: 'dry_chemical',
  rating: '',
  size: '',
  manufacturer: '',
  serial: '',
  manufacturedOn: null,
  inServiceOn: null,
  building: '',
  floor: '',
  room: '',
  spot: '',
};

/** Adds a unit, edits or moves one (`unit`), or puts another one in its place (`unit` and `swap`). */
export default function UnitForm() {
  const {
    site,
    unit: unitId,
    visit,
    tag,
    swap,
  } = useLocalSearchParams<{ site: string; unit?: string; visit?: string; tag?: string; swap?: string }>();
  const data = useLive(`form ${unitId}`, async (store) => ({
    unit: unitId ? await store.unit(unitId) : null,
    today: await store.today(),
  }));
  if (!data) return <Loading />;
  if (swap && data.unit) return <Swap old={data.unit} visit={visit} today={data.today} />;
  return <Details site={site} unit={data.unit} tag={tag ?? null} visit={visit} today={data.today} />;
}

function useUnitFields(start: UnitFields) {
  const [fields, setFields] = useState(start);
  const [year, setYear] = useState(start.manufacturedOn?.slice(0, 4) ?? '');
  const [month, setMonth] = useState(start.manufacturedOn ? String(Number(start.manufacturedOn.slice(5, 7))) : '');
  const set = (change: Partial<UnitFields>) => setFields((now) => ({ ...now, ...change }));
  /** The date on the label. Only the year is required: without a month, January is the safe choice. */
  const read = (today: string): { value: UnitFields } | { problem: string } => {
    let manufacturedOn: string | null = null;
    if (year.trim()) {
      manufacturedOn = `${year.trim()}-${(month.trim() || '1').padStart(2, '0')}-01`;
      if (!isCalendarDate(manufacturedOn) || manufacturedOn < '1950' || manufacturedOn > today)
        return { problem: 'Check the month and year it was made.' };
      // An edit of something else must not change the day of a full date.
      if (start.manufacturedOn?.slice(0, 7) === manufacturedOn.slice(0, 7)) manufacturedOn = start.manufacturedOn;
    } else if (month.trim()) return { problem: 'Add the year it was made.' };
    return { value: { ...fields, manufacturedOn } };
  };
  return { fields, set, read, year, setYear, month, setMonth };
}
type FormState = ReturnType<typeof useUnitFields>;

function LabelFields({ form }: { form: FormState }) {
  const { fields, set } = form;
  return (
    <>
      <Choice<ExtinguisherType> label="Type" options={TYPES} value={fields.type} onChange={(type) => set({ type })} />
      <Row>
        <Grow>
          <Field
            label="Size"
            placeholder="10 lb"
            value={fields.size}
            onChangeText={(size) => set({ size })}
            maxLength={40}
          />
        </Grow>
        <Grow>
          <Field
            label="Rating"
            placeholder="4-A:80-B:C"
            value={fields.rating}
            onChangeText={(rating) => set({ rating })}
            maxLength={40}
            autoCapitalize="characters"
          />
        </Grow>
      </Row>
      <Row>
        <Grow>
          <Field
            label="Month made"
            placeholder="1 to 12"
            value={form.month}
            onChangeText={form.setMonth}
            keyboardType="number-pad"
            maxLength={2}
          />
        </Grow>
        <Grow>
          <Field
            label="Year made"
            placeholder="2021"
            value={form.year}
            onChangeText={form.setYear}
            keyboardType="number-pad"
            maxLength={4}
          />
        </Grow>
      </Row>
      <Field
        label="Manufacturer"
        value={fields.manufacturer}
        onChangeText={(manufacturer) => set({ manufacturer })}
        maxLength={120}
      />
      <Field
        label="Serial number"
        value={fields.serial}
        onChangeText={(serial) => set({ serial })}
        maxLength={120}
        autoCapitalize="characters"
        autoCorrect={false}
      />
    </>
  );
}
function PlaceFields({ form: { fields, set } }: { form: FormState }) {
  return (
    <>
      <Field label="Building" value={fields.building} onChangeText={(building) => set({ building })} maxLength={120} />
      <Row>
        <Grow>
          <Field label="Floor" value={fields.floor} onChangeText={(floor) => set({ floor })} maxLength={60} />
        </Grow>
        <Grow>
          <Field label="Room" value={fields.room} onChangeText={(room) => set({ room })} maxLength={120} />
        </Grow>
      </Row>
      <Field
        label="Exact place"
        placeholder="Left of the exit"
        value={fields.spot}
        onChangeText={(spot) => set({ spot })}
        maxLength={200}
      />
    </>
  );
}

/** A tag that is free, chosen by scanning or typing. */
function TagPicker({ tag, onChange }: { tag: string | null; onChange: (tag: string | null) => void }) {
  const { store } = useWork();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState('');
  return (
    <View style={{ gap: 10 }}>
      <Row>
        <Grow>
          <T as="strong">Tag</T>
          <T as="code">{tag ?? 'None yet'}</T>
        </Grow>
        <Button icon="scan" onPress={() => setOpen(!open)}>
          {open ? 'Close' : tag ? 'Change' : 'Scan tag'}
        </Button>
      </Row>
      {problem !== '' && <Notice kind="error">{problem}</Notice>}
      {open && (
        <Scanner
          height={200}
          onCode={async (code) => {
            if (await store.unitByTag(code)) return setProblem(`Tag ${code} is already on another unit.`);
            setProblem('');
            setOpen(false);
            onChange(code);
          }}
        />
      )}
    </View>
  );
}

function Details({
  site,
  unit,
  tag: scanned,
  visit,
  today,
}: {
  site: string;
  unit: UnitState | null;
  tag: string | null;
  visit?: string;
  today: string;
}) {
  const record = useRecord();
  // The values as they were when the form opened. The server compares them to find edits that collided.
  const [before] = useState<UnitFields>(() => (unit ? unitFields.parse(unit) : { ...EMPTY, inServiceOn: today }));
  const form = useUnitFields(before);
  const [tag, setTag] = useState(scanned);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [problem, setProblem] = useState('');
  const save = async () => {
    const read = form.read(today);
    if ('problem' in read) return setProblem(read.problem);
    if (unit) {
      const keys = (Object.keys(before) as (keyof UnitFields)[]).filter((key) => read.value[key] !== before[key]);
      const pick = (from: UnitFields) => Object.fromEntries(keys.map((key) => [key, from[key]]));
      if (keys.length)
        await record([
          { type: 'unit.update', payload: { unitId: unit.id, changes: pick(read.value), base: pick(before) } },
        ]);
      return goBack();
    }
    const id = newId();
    await record(
      [
        {
          type: 'unit.create',
          payload: {
            ...read.value,
            unitId: id,
            siteId: site,
            tagCode: tag,
            photoIds: photos.map((photo) => photo.file.id),
          },
        },
      ],
      photos.map((photo) => photo.file),
    );
    router.replace({ pathname: '/unit/[id]', params: { id, ...(visit ? { visit } : {}) } });
  };
  return (
    <Screen
      title={unit ? 'Move or edit' : 'Add a unit'}
      footer={
        <Button kind="primary" onPress={save}>
          {unit ? 'Save changes' : 'Add unit'}
        </Button>
      }
    >
      {problem !== '' && <Notice kind="error">{problem}</Notice>}
      {!unit && <TagPicker tag={tag} onChange={setTag} />}
      <T as="heading">Where it hangs</T>
      <PlaceFields form={form} />
      <T as="heading">From the label</T>
      <LabelFields form={form} />
      {!unit && <PhotoPicker label="Photo of the label" photos={photos} onChange={setPhotos} />}
    </Screen>
  );
}

function Swap({ old, visit, today }: { old: UnitState; visit?: string; today: string }) {
  const { store } = useWork();
  const record = useRecord();
  const [kind, setKind] = useState<'new' | 'known'>('new');
  const [spare, setSpare] = useState<{ id: string; tagCode: string | null } | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  const form = useUnitFields({ ...EMPTY, type: old.type, size: old.size, rating: old.rating, inServiceOn: today });
  const save = async () => {
    const newUnitId = kind === 'known' ? spare!.id : newId();
    let newUnit = null;
    if (kind === 'new') {
      const read = form.read(today);
      if ('problem' in read) return setProblem(read.problem);
      newUnit = { ...read.value, tagCode: tag };
    }
    await record([{ type: 'unit.swap', payload: { oldUnitId: old.id, newUnitId, newUnit } }]);
    router.replace({ pathname: '/unit/[id]', params: { id: newUnitId, ...(visit ? { visit } : {}) } });
  };
  return (
    <Screen
      title="Swap unit"
      footer={
        <Button kind="primary" onPress={save} disabled={kind === 'known' && !spare}>
          Swap units
        </Button>
      }
    >
      <T>{`${old.tagCode ?? 'The old unit'} comes out of service. The other unit takes its place at ${place(old)}. Both keep their history.`}</T>
      {problem !== '' && <Notice kind="error">{problem}</Notice>}
      <Choice
        label="The unit going in"
        options={[
          ['new', 'Not registered yet'],
          ['known', 'Has a tag already'],
        ]}
        value={kind}
        onChange={setKind}
      />
      {kind === 'known' ? (
        <>
          {spare && <Notice kind="ok">{`${spare.tagCode} goes in.`}</Notice>}
          <Scanner
            height={200}
            onCode={async (code) => {
              const other = await store.unitByTag(code);
              const wrong = !other || other.id === old.id || other.status === 'removed';
              setProblem(
                wrong ? `Tag ${code} is not on a unit you can use. Units of other sites are not on this phone.` : '',
              );
              setSpare(wrong ? null : other);
            }}
          />
        </>
      ) : (
        <>
          <TagPicker tag={tag} onChange={setTag} />
          <LabelFields form={form} />
        </>
      )}
    </Screen>
  );
}
