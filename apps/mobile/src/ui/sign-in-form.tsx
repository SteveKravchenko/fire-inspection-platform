import { useState } from 'react';
import { Linking } from 'react-native';
import { call, messageOf, type TokenPair } from '../lib/api';
import { WEB_URL } from '../lib/config';
import { useSession } from '../lib/session';
import { Button, Field, Notice, T } from './kit';

type LoginAnswer = { status: 'totp_required' | 'totp_setup'; challengeToken: string } | ({ status: 'ok' } & TokenPair);

export function SignInForm({ onDone }: { onDone?: () => void }) {
  const { signIn } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  const attempt = async (work: () => Promise<void>) => {
    setProblem('');
    try {
      await work();
    } catch (error) {
      setProblem(messageOf(error));
    }
  };
  const finish = async (tokens: TokenPair) => {
    await signIn(tokens);
    onDone?.();
  };
  const login = () =>
    attempt(async () => {
      const answer = await call<LoginAnswer>('/auth/login', { email: email.trim(), password });
      if (answer.status === 'ok') await finish(answer);
      else if (answer.status === 'totp_required') setChallenge(answer.challengeToken);
      else
        setProblem('Your role needs two-step sign-in. Sign in on the website once to set it up, then come back here.');
    });
  const verify = () =>
    attempt(async () =>
      finish(await call<TokenPair>('/auth/2fa/verify', { challengeToken: challenge, code: code.trim() })),
    );

  return (
    <>
      {problem !== '' && <Notice kind="error">{problem}</Notice>}
      {challenge === null ? (
        <>
          <Field
            label="Email"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
          />
          <Field
            label="Password"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoComplete="current-password"
            onSubmitEditing={login}
          />
          <Button kind="primary" onPress={login} disabled={!email.trim() || !password}>
            Sign in
          </Button>
          <Button onPress={() => Linking.openURL(`${WEB_URL}/forgot-password`)}>Forgot password</Button>
        </>
      ) : (
        <>
          <T>Enter the code from your authenticator app.</T>
          <Field
            label="6-digit code"
            value={code}
            onChangeText={setCode}
            keyboardType="number-pad"
            autoComplete="one-time-code"
            maxLength={11}
            onSubmitEditing={verify}
          />
          <Button kind="primary" onPress={verify} disabled={code.trim().length < 6}>
            Continue
          </Button>
          <Button onPress={() => setChallenge(null)}>Start over</Button>
        </>
      )}
    </>
  );
}
