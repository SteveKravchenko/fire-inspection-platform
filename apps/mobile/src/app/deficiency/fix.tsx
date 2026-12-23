import { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { useLive, useRecord } from '../../lib/session';
import { Button, Card, Field, goBack, Grow, IconButton, Loading, Row, Screen, T } from '../../ui/kit';

export default function FixDeficiency() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const record = useRecord();
  const [parts, setParts] = useState<{ name: string; quantity: number }[]>([]);
  const [other, setOther] = useState('');
  const [note, setNote] = useState('');
  const items = useLive('parts', async (store) => (await store.priceItems()).filter((item) => item.kind === 'part'));
  if (!items) return <Loading />;
  const change = (name: string, by: number) => {
    const known = parts.some((part) => part.name === name);
    setParts(
      (known
        ? parts.map((part) => (part.name === name ? { ...part, quantity: part.quantity + by } : part))
        : [...parts, { name, quantity: 1 }]
      ).filter((part) => part.quantity > 0),
    );
  };
  return (
    <Screen
      title="Fixed on site"
      footer={
        <Button
          kind="primary"
          icon="check"
          onPress={async () => {
            await record([{ type: 'deficiency.fix', payload: { deficiencyId: id, note, parts } }]);
            goBack();
          }}
        >
          Mark as fixed
        </Button>
      }
    >
      <T as="heading">Parts used</T>
      {parts.length > 0 && (
        <Card>
          {parts.map((part) => (
            <Row key={part.name}>
              <Grow>
                <T as="strong">{part.name}</T>
              </Grow>
              <IconButton icon="minus" label={`One less ${part.name}`} onPress={() => change(part.name, -1)} />
              <T as="code">{part.quantity}</T>
              <IconButton icon="plus" label={`One more ${part.name}`} onPress={() => change(part.name, 1)} />
            </Row>
          ))}
        </Card>
      )}
      <Row wrap>
        {items
          .filter((item) => !parts.some((part) => part.name === item.name))
          .map((item) => (
            <Button key={item.id} icon="plus" onPress={() => change(item.name, 1)}>
              {item.name}
            </Button>
          ))}
      </Row>
      <Row>
        <View style={{ flex: 1 }}>
          <Field label="Another part" value={other} onChangeText={setOther} maxLength={160} />
        </View>
        <View style={{ alignSelf: 'flex-end' }}>
          <Button
            disabled={!other.trim()}
            onPress={() => {
              change(other.trim(), 1);
              setOther('');
            }}
          >
            Add
          </Button>
        </View>
      </Row>
      <Field
        label="What you did"
        placeholder="Optional"
        value={note}
        onChangeText={setNote}
        multiline
        maxLength={2000}
      />
    </Screen>
  );
}
