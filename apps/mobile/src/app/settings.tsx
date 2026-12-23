import { useState } from 'react';
import Constants from 'expo-constants';
import { Linking, View } from 'react-native';
import { messageOf } from '../lib/api';
import { WEB_URL } from '../lib/config';
import { count } from '../lib/format';
import { useLive, useSession, useWork } from '../lib/session';
import { confirm } from '../ui/confirm';
import { Button, Card, Field, Notice, Row, Screen, T, Toggle } from '../ui/kit';
import { useSunlight } from '../ui/theme';

export default function Settings() {
  const { sun, setSun } = useSunlight();
  const { api } = useWork();
  const { signOut } = useSession();
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState('');
  const data = useLive('settings', async (store) => ({
    account: await store.account(),
    summary: await store.summary(),
  }));
  const unsent = data ? data.summary.waiting + data.summary.rejected + data.summary.files : 0;
  const leave = async () => {
    if (
      unsent > 0 &&
      !(await confirm(
        'Some work is not sent yet',
        `${count(unsent, 'item')} on this phone did not reach the office. If you sign out, it stays here and is sent after you sign in on this phone again.`,
        'Sign out anyway',
      ))
    )
      return;
    await signOut();
  };
  return (
    <Screen title="Settings">
      {data?.account && (
        <Card>
          <T as="heading">{data.account.user.name}</T>
          <T>{data.account.company.name}</T>
          <T as="small">
            {data.account.user.licenseNumber
              ? `License ${data.account.user.licenseNumber}`
              : 'No license number on file. Ask the office to add it.'}
          </T>
        </Card>
      )}
      <Card>
        <Toggle
          label="Sunlight colors"
          hint="Black on white with thick lines, for bright light."
          value={sun}
          onChange={setSun}
        />
      </Card>
      <Button onPress={leave}>Sign out</Button>
      <Card>
        <T as="heading">Delete your account</T>
        <T as="small">
          Your sign-in and personal details are removed. Inspections you recorded stay in the company's safety records.
        </T>
        {deleting ? (
          <View style={{ gap: 10 }}>
            {problem !== '' && <Notice kind="error">{problem}</Notice>}
            {unsent > 0 && (
              <Notice kind="error">{`${count(unsent, 'item')} on this phone would be lost. Sync first.`}</Notice>
            )}
            <Field
              label="Your password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="current-password"
            />
            <Button
              kind="danger"
              disabled={!password || unsent > 0}
              onPress={async () => {
                setProblem('');
                try {
                  await api.post('/auth/delete-account', { password });
                  await signOut();
                } catch (error) {
                  setProblem(messageOf(error));
                }
              }}
            >
              Delete my account
            </Button>
          </View>
        ) : (
          <Button kind="danger" onPress={() => setDeleting(true)}>
            Delete account
          </Button>
        )}
      </Card>
      <Row wrap>
        <Button onPress={() => Linking.openURL(`${WEB_URL}/privacy`)}>Privacy</Button>
        <Button onPress={() => Linking.openURL(`${WEB_URL}/terms`)}>Terms</Button>
      </Row>
      <T as="small">Version {Constants.expoConfig?.version ?? '1.0.0'}</T>
    </Screen>
  );
}
