import { useRef, useState } from 'react';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Linking, Vibration, View } from 'react-native';
import { Button, Field, Row, T } from './kit';
import { useTheme } from './theme';

/** Reads tags with the camera, one after another. A code can always be typed, for a tag the camera cannot read. */
export function Scanner({
  onCode,
  height = 280,
  paused,
}: {
  onCode: (code: string) => void;
  height?: number;
  paused?: boolean;
}) {
  const theme = useTheme();
  const [permission, ask] = useCameraPermissions();
  const [typed, setTyped] = useState('');
  const last = useRef({ code: '', at: 0 });
  const enter = () => {
    if (!typed.trim()) return;
    onCode(typed.trim());
    setTyped('');
  };
  return (
    <View style={{ gap: 12 }}>
      <View
        style={{
          height,
          backgroundColor: '#15181B',
          borderRadius: 5,
          overflow: 'hidden',
          justifyContent: 'center',
          padding: permission?.granted ? 0 : 20,
          gap: 12,
        }}
      >
        {permission?.granted ? (
          <CameraView
            style={{ flex: 1 }}
            active={!paused}
            barcodeScannerSettings={{
              barcodeTypes: ['qr', 'code128', 'code39', 'datamatrix', 'ean13', 'upc_a', 'itf14'],
            }}
            onBarcodeScanned={({ data }) => {
              // The camera reports the same tag many times a second.
              const now = Date.now();
              if (data === last.current.code && now - last.current.at < 3000) return void (last.current.at = now);
              last.current = { code: data, at: now };
              Vibration.vibrate(60);
              onCode(data);
            }}
          />
        ) : (
          <>
            <T style={{ color: '#FFFFFF', textAlign: 'center' }}>Use the camera to scan tags</T>
            <Button onPress={() => (permission && !permission.canAskAgain ? Linking.openSettings() : ask())}>
              {permission && !permission.canAskAgain ? 'Open settings' : 'Allow camera'}
            </Button>
          </>
        )}
      </View>
      <Row>
        <View style={{ flex: 1 }}>
          <Field
            label="Or type the code"
            value={typed}
            onChangeText={setTyped}
            onSubmitEditing={enter}
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="search"
          />
        </View>
        <View style={{ alignSelf: 'flex-end' }}>
          <Button onPress={enter}>Find</Button>
        </View>
      </Row>
      <View style={{ height: theme.border, backgroundColor: theme.line }} />
    </View>
  );
}
