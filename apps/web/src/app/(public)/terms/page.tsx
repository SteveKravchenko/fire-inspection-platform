import type { Metadata } from 'next';
import { APP_NAME, GRACE_DAYS, TRIAL_DAYS } from '@fip/core';
import { Legal } from '@/components/legal';

export const metadata: Metadata = { title: 'Terms' };
export default function Terms() {
  return (
    <Legal title="Terms of service">
      <h2>What {APP_NAME} does</h2>
      <p>
        {APP_NAME} records fire extinguisher inspections and creates reports from them. The due dates come from rules
        you can edit. You remain responsible for doing the work correctly and for following the fire code your local
        authority enforces.
      </p>
      <h2>Trial and payment</h2>
      <p>
        The trial lasts {TRIAL_DAYS} days and needs no card. If a payment fails, everything keeps working for{' '}
        {GRACE_DAYS} days. After that the account is read-only until you pay. Your records are never deleted because of
        a late payment, and phones can always send finished inspections.
      </p>
      <h2>Your records</h2>
      <p>
        You own the records you enter. You can export them at any time. Finished inspections cannot be changed or
        deleted. A correction is added next to the original.
      </p>
    </Legal>
  );
}
