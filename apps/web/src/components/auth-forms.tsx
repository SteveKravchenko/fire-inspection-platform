'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { acceptInviteInput, emailInput, loginInput, resetInput, signupInput, totpInput } from '@fip/core';
import { api } from '@/lib/api';
import { useLinkToken } from '@/lib/token';
import { Check, Field, Form } from './form';
import { Focused } from './public';
import { Button, LinkButton, Loading, Problem, TextLink } from './ui';

type LoginResult = { status: 'ok' } | { status: 'totp_required' | 'totp_setup'; challengeToken: string };

export function Login() {
  const router = useRouter();
  const next = useSearchParams().get('next');
  const [challenge, setChallenge] = useState<{ token: string; setup: boolean } | null>(null);
  // Only addresses inside the app, so a crafted link cannot send someone elsewhere after signing in.
  const enter = () => router.replace(next && /^\/app(?:[/?]|$)/.test(next) ? next : '/app');
  if (challenge) return <SecondFactor {...challenge} onDone={enter} onRestart={() => setChallenge(null)} />;
  return (
    <Focused
      title="Sign in"
      sub={
        <>
          New here? <TextLink href="/signup">Start a free trial</TextLink>
        </>
      }
    >
      <Form
        schema={loginInput}
        submit="Sign in"
        wideSubmit
        onSubmit={async (body) => {
          const result = await api<LoginResult>('/auth/login', { method: 'POST', body });
          if (result.status === 'ok') enter();
          else setChallenge({ token: result.challengeToken, setup: result.status === 'totp_setup' });
        }}
      >
        <Field label="Email" name="email" type="email" autoComplete="username" autoFocus />
        <Field label="Password" name="password" type="password" autoComplete="current-password" />
      </Form>
      <p className="mt-4 text-center">
        <TextLink href="/forgot-password">Forgot your password?</TextLink>
      </p>
    </Focused>
  );
}

function SecondFactor({
  token,
  setup,
  onDone,
  onRestart,
}: {
  token: string;
  setup: boolean;
  onDone: () => void;
  onRestart: () => void;
}) {
  const [secret, setSecret] = useState<{ secret: string; qrCode: string } | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  useEffect(() => {
    if (!setup) return;
    let current = true;
    api<{ secret: string; qrCode: string }>('/auth/2fa/setup', {
      method: 'POST',
      body: { challengeToken: token },
    }).then(
      (result) => current && setSecret(result),
      (error: unknown) => current && setFailure(error),
    );
    return () => {
      current = false;
    };
  }, [setup, token]);
  return (
    <Focused
      title={setup ? 'Set up two-step sign-in' : 'Enter your code'}
      sub={
        setup
          ? 'Your account can see every customer’s records, so it needs a second step. Scan this with an authenticator app such as Google Authenticator or 1Password.'
          : 'Open your authenticator app and enter the 6-digit code.'
      }
    >
      {failure !== null && <Problem error={failure} />}
      {setup && !secret && failure === null && <Loading />}
      {secret && (
        <div className="mb-5 text-center">
          <img src={secret.qrCode} alt="QR code for your authenticator app" className="mx-auto size-48" />
          <p className="text-ink-2 mt-2 text-[13px]">No camera? Enter this key by hand:</p>
          <p className="code break-all whitespace-normal select-all">{secret.secret}</p>
        </div>
      )}
      <Form
        schema={totpInput}
        submit="Continue"
        wideSubmit
        onSubmit={async (body) => {
          await api('/auth/2fa/verify', { method: 'POST', body: { ...body, challengeToken: token } });
          onDone();
        }}
      >
        <Field
          label="6-digit code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          autoFocus
        />
      </Form>
      <p className="mt-4 text-center">
        <Button look="quiet" small onClick={onRestart}>
          Use another account
        </Button>
      </p>
    </Focused>
  );
}

export function Signup() {
  const [sentTo, setSentTo] = useState('');
  if (sentTo)
    return (
      <Focused
        title="Check your email"
        sub={
          <>
            We sent a link to <b className="text-ink">{sentTo}</b>. Open it to confirm your address, then sign in.
          </>
        }
      >
        <p className="text-ink-2">
          Nothing there after a few minutes? Look in the spam folder, or sign up again with the right address.
        </p>
      </Focused>
    );
  return (
    <Focused
      title="Start your free trial"
      sub={
        <>
          14 days, no card needed. Already a customer? <TextLink href="/login">Sign in</TextLink>
        </>
      }
    >
      <Form
        schema={signupInput}
        extra={{ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }}
        submit="Create account"
        wideSubmit
        onSubmit={async (body) => {
          await api('/auth/signup', { method: 'POST', body });
          setSentTo(body.email);
        }}
      >
        <Field label="Company name" name="companyName" autoComplete="organization" autoFocus />
        <Field label="Your name" name="name" autoComplete="name" />
        <Field label="Work email" name="email" type="email" autoComplete="username" />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="new-password"
          hint="At least 12 characters. A few random words work well."
        />
        <Check
          name="acceptTerms"
          label={
            <>
              I accept the{' '}
              <TextLink href="/terms" target="_blank">
                terms
              </TextLink>{' '}
              and the{' '}
              <TextLink href="/privacy" target="_blank">
                privacy policy
              </TextLink>
            </>
          }
        />
      </Form>
    </Focused>
  );
}

export function ForgotPassword() {
  const [sent, setSent] = useState(false);
  if (sent)
    return (
      <Focused
        title="Check your email"
        sub="If that address has an account, a link to choose a new password is on its way."
      >
        <LinkButton href="/login">Back to sign in</LinkButton>
      </Focused>
    );
  return (
    <Focused title="Reset your password" sub="Enter your email and we will send you a link.">
      <Form
        schema={emailInput}
        submit="Send link"
        wideSubmit
        onSubmit={async (body) => {
          await api('/auth/password/forgot', { method: 'POST', body });
          setSent(true);
        }}
      >
        <Field label="Email" name="email" type="email" autoComplete="username" autoFocus />
      </Form>
    </Focused>
  );
}

const Broken = () => (
  <Focused
    title="This link is incomplete"
    sub="Open the link in the email again, or copy all of it into the address bar."
  >
    <LinkButton href="/login">Go to sign in</LinkButton>
  </Focused>
);
const Finished = ({ title, sub }: { title: string; sub: ReactNode }) => (
  <Focused title={title} sub={sub}>
    <LinkButton href="/login" look="primary">
      Sign in
    </LinkButton>
  </Focused>
);

export function ResetPassword() {
  const token = useLinkToken();
  const [done, setDone] = useState(false);
  if (done)
    return <Finished title="Password changed" sub="Every device was signed out. Sign in with your new password." />;
  if (token === undefined) return <Loading />;
  if (token === null) return <Broken />;
  return (
    <Focused title="Choose a new password">
      <Form
        schema={resetInput}
        extra={{ token }}
        submit="Change password"
        wideSubmit
        onSubmit={async (body) => {
          await api('/auth/password/reset', { method: 'POST', body });
          setDone(true);
        }}
      >
        <Field
          label="New password"
          name="password"
          type="password"
          autoComplete="new-password"
          hint="At least 12 characters"
          autoFocus
        />
      </Form>
    </Focused>
  );
}

export function AcceptInvite() {
  const token = useLinkToken();
  const [done, setDone] = useState(false);
  if (done)
    return <Finished title="You’re in" sub="Technicians sign in on the phone app. Office staff sign in here." />;
  if (token === undefined) return <Loading />;
  if (token === null) return <Broken />;
  return (
    <Focused title="Join your team" sub="Check your name and choose a password.">
      <Form
        schema={acceptInviteInput}
        extra={{ token }}
        submit="Join"
        wideSubmit
        onSubmit={async (body) => {
          await api('/auth/invite/accept', { method: 'POST', body });
          setDone(true);
        }}
      >
        <Field label="Your name" name="name" autoComplete="name" hint="Printed on your inspection reports" autoFocus />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="new-password"
          hint="At least 12 characters"
        />
      </Form>
    </Focused>
  );
}

/** Confirming takes a click, because mail scanners open links by themselves and would use them up. */
export function VerifyEmail() {
  const token = useLinkToken();
  const [state, setState] = useState<'ready' | 'busy' | 'done'>('ready');
  const [failure, setFailure] = useState<unknown>(null);
  if (state === 'done')
    return <Finished title="Email confirmed" sub="Your trial has started. Sign in to set up your company." />;
  if (token === undefined) return <Loading />;
  if (token === null) return <Broken />;
  async function confirm() {
    setState('busy');
    try {
      await api('/auth/verify-email', { method: 'POST', body: { token } });
      setState('done');
    } catch (error) {
      setFailure(error);
      setState('ready');
    }
  }
  return (
    <Focused title="Confirm your email" sub="One click and your trial starts.">
      {failure !== null && (
        <div className="mb-4">
          <Problem error={failure} />
        </div>
      )}
      <Button look="primary" busy={state === 'busy'} onClick={() => void confirm()} className="w-full">
        Confirm my email
      </Button>
    </Focused>
  );
}
