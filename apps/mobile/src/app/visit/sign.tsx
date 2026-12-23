import { useState } from 'react';
import { localDate } from '@fip/core';
import type { Draft } from '@fip/sync-client';
import { router, useLocalSearchParams } from 'expo-router';
import { needsWork } from '../../lib/due';
import { count } from '../../lib/format';
import { newId, useLive, useRecord } from '../../lib/session';
import { confirm } from '../../ui/confirm';
import { Button, Card, Field, Loading, Notice, Screen, T } from '../../ui/kit';
import { SignaturePad, toFile, type Drawing } from '../../ui/signature-pad';

export default function Sign() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const record = useRecord();
  const [drawing, setDrawing] = useState(false);
  const [mine, setMine] = useState<Drawing | null>(null);
  const [theirs, setTheirs] = useState<Drawing | null>(null);
  const [name, setName] = useState('');
  const data = useLive(`sign ${id}`, async (store) => {
    const visit = await store.visit(id);
    if (!visit) return null;
    const [site, units, inspections, account, today] = await Promise.all([
      store.site(visit.siteId),
      store.units(visit.siteId),
      store.inspectionsAt(visit.siteId),
      store.account(),
      store.today(),
    ]);
    const now = inspections.filter(
      (inspection) => localDate(inspection.performedAt, account!.company.timezone) === today,
    );
    return {
      site,
      account: account!,
      passed: now.filter((inspection) => inspection.passed).length,
      failed: now.filter((inspection) => !inspection.passed).length,
      left: units.filter(needsWork).length,
      open: units.reduce((sum, unit) => sum + unit.openDeficiencies, 0),
    };
  });
  if (data === undefined) return <Loading />;
  if (!data?.site)
    return (
      <Screen title="Finish visit">
        <Notice kind="info">This visit is no longer on your route.</Notice>
      </Screen>
    );
  const { site, account, passed, failed, left, open } = data;
  const submit = async () => {
    if (
      !theirs &&
      !(await confirm(
        'Submit without the customer’s signature?',
        'The report will say “Not signed” for the customer.',
        'Submit',
      ))
    )
      return;
    const operations: Draft[] = [];
    const files = [];
    for (const [role, signature, signerName] of [
      ['technician', mine, account.user.name],
      ['customer', theirs, name],
    ] as const) {
      if (!signature) continue;
      const file = toFile(signature);
      files.push(file);
      operations.push({
        type: 'signature.capture',
        payload: { signatureId: newId(), visitId: id, role, signerName, fileId: file.id },
      });
    }
    operations.push({ type: 'visit.submit', payload: { visitId: id } });
    await record(operations, files);
    router.dismissTo('/');
  };
  return (
    <Screen
      title="Finish visit"
      scrollEnabled={!drawing}
      footer={
        <Button kind="primary" onPress={submit} disabled={!mine || (theirs !== null && !name.trim())}>
          Submit visit
        </Button>
      }
    >
      <Card>
        <T as="heading">{site.name}</T>
        <T>{`${count(passed + failed, 'inspection')} today, ${failed} failed`}</T>
        <T>{count(open, 'open deficiency', 'open deficiencies')}</T>
        {left > 0 && (
          <Notice kind="warning">{`${count(left, 'unit')} here still ${left === 1 ? 'has' : 'have'} work due.`}</Notice>
        )}
      </Card>
      <T as="heading">Your signature</T>
      <T as="small">{`${account.user.name}${account.user.licenseNumber ? `, license ${account.user.licenseNumber}` : ', no license number on file. Ask the office to add it.'}`}</T>
      <SignaturePad label="Your signature" value={mine} onChange={setMine} onActive={setDrawing} />
      <T as="heading">Customer’s signature</T>
      <Field
        label="Printed name"
        value={name}
        onChangeText={setName}
        maxLength={120}
        autoComplete="off"
        autoCapitalize="words"
      />
      <SignaturePad label="Customer’s signature" value={theirs} onChange={setTheirs} onActive={setDrawing} />
      <T as="small">
        {site.contacts.length
          ? `The report is emailed to ${site.contacts.map((contact) => contact.name).join(', ')} once this phone has synced.`
          : 'This site has no contact, so nobody gets the report by email. The office can add one.'}
      </T>
    </Screen>
  );
}
