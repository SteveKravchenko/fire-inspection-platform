import type { Metadata } from 'next';
import { APP_NAME } from '@fip/core';
import { Legal } from '@/components/legal';
import { TextLink } from '@/components/ui';

export const metadata: Metadata = { title: 'Privacy' };
export default function Privacy() {
  return (
    <Legal title="Privacy policy">
      <h2>What we store</h2>
      <ul>
        <li>Accounts: name, email address, role, license number and its expiry date.</li>
        <li>Work records: sites, contacts, equipment, inspections, photos, signatures, quotes and reports.</li>
        <li>
          Check-in location: one GPS position when a technician checks in at a site. {APP_NAME} never tracks location in
          the background.
        </li>
        <li>Security records: sign-in sessions, and who changed what and when.</li>
      </ul>
      <h2>What we use it for</h2>
      <p>Only to run the service for the company that entered it. We do not sell data and we show no advertising.</p>
      <h2>Who receives it</h2>
      <p>
        Reports and quotes go to the contacts the company chooses. Hosting, email and payment providers process data for
        us.
      </p>
      <h2>Deleting an account</h2>
      <p>
        You can delete your account in the phone app under Settings, or{' '}
        <TextLink href="/delete-account">on this page</TextLink>. Your sign-in data is removed. Finished inspections
        keep the inspector’s name and license number, because the companies must be able to show who did the work.
      </p>
    </Legal>
  );
}
