import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useRecord, useWork } from '../../lib/session';
import { goBack, Notice, Screen, T } from '../../ui/kit';
import { Scanner } from '../../ui/scanner';

export default function AttachTag() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { store } = useWork();
  const record = useRecord();
  const [taken, setTaken] = useState<string | null>(null);
  const attach = async (code: string) => {
    const other = await store.unitByTag(code);
    if (other && other.id !== id) return setTaken(code);
    if (!other) await record([{ type: 'unit.assign_tag', payload: { unitId: id, tagCode: code } }]);
    if (router.canGoBack()) goBack();
  };
  return (
    <Screen title="Attach a tag">
      <T>Fix the new tag to the unit, then scan it. The unit keeps its history.</T>
      {taken && <Notice kind="error">{`Tag ${taken} is already on another unit. Use a different tag.`}</Notice>}
      <Scanner onCode={attach} />
    </Screen>
  );
}
