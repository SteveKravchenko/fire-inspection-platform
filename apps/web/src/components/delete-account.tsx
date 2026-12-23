'use client';
import { useState } from 'react';
import { z } from 'zod';
import { api, useGet } from '@/lib/api';
import type { Me } from '@/lib/types';
import { Check, Field, Form } from './form';
import { Focused } from './public';
import { Loaded } from './ui';

const input = z.object({
  password: z.string().min(1, 'Enter your password'),
  sure: z.literal(true, 'Confirm that you want to delete your account'),
});

export function DeleteAccount() {
  const [done, setDone] = useState(false);
  if (done)
    return (
      <Focused title="Your account is deleted" sub="You were signed out on every device.">
        <p className="text-ink-2">Finished inspections stay with your company and keep your name and license number.</p>
      </Focused>
    );
  return <Confirm onDone={() => setDone(true)} />;
}

function Confirm({ onDone }: { onDone: () => void }) {
  const me = useGet<Me>('/auth/me');
  return (
    <Focused
      title="Delete your account"
      sub="This removes your sign-in, your email address and your license details. It cannot be undone."
    >
      <Loaded query={me}>
        {(data) => (
          <Form
            schema={input}
            submit="Delete my account"
            look="danger"
            wideSubmit
            onSubmit={async ({ password }) => {
              await api('/auth/delete-account', { method: 'POST', body: { password } });
              onDone();
            }}
          >
            <p>
              Signed in as <b>{data.name}</b> at {data.company.name}. Finished inspections stay with the company and
              keep your name and license number.
            </p>
            <Field label="Password" name="password" type="password" autoComplete="current-password" />
            <Check name="sure" label="Yes, delete my account" />
          </Form>
        )}
      </Loaded>
    </Focused>
  );
}
