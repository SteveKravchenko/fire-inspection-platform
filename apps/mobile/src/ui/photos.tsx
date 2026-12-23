import { useState } from 'react';
import { fromBase64, type NewFile } from '@fip/sync-client';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { launchCameraAsync, requestCameraPermissionsAsync } from 'expo-image-picker';
import { Image, View } from 'react-native';
import { newId } from '../lib/session';
import { Button, Row, T } from './kit';

export interface Photo {
  uri: string;
  file: NewFile;
}
const LONGEST_SIDE = 1600;

/** Takes a photo and makes it small enough to send over a weak connection: about 300 KB instead of 5 MB. */
async function takePhoto(): Promise<Photo | 'denied' | null> {
  if (!(await requestCameraPermissionsAsync()).granted) return 'denied';
  const shot = await launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false });
  const picture = shot.canceled ? undefined : shot.assets[0];
  if (!picture) return null;
  const context = ImageManipulator.manipulate(picture.uri);
  if (Math.max(picture.width, picture.height) > LONGEST_SIDE)
    context.resize(picture.width >= picture.height ? { width: LONGEST_SIDE } : { height: LONGEST_SIDE });
  const saved = await (await context.renderAsync()).saveAsync({ compress: 0.6, format: SaveFormat.JPEG, base64: true });
  if (!saved.base64) throw new Error('The photo could not be read');
  return {
    uri: saved.uri,
    file: { id: newId(), kind: 'photo', contentType: 'image/jpeg', bytes: fromBase64(saved.base64) },
  };
}

export function PhotoPicker({
  label,
  photos,
  onChange,
}: {
  label: string;
  photos: Photo[];
  onChange: (photos: Photo[]) => void;
}) {
  const [problem, setProblem] = useState('');
  return (
    <View style={{ gap: 10 }}>
      {photos.length > 0 && (
        <Row wrap>
          {photos.map((photo, i) => (
            <View key={photo.file.id} style={{ gap: 4 }}>
              <Image
                source={{ uri: photo.uri }}
                aria-label={`Photo ${i + 1}`}
                style={{ width: 104, height: 104, borderRadius: 5 }}
              />
              <Button onPress={() => onChange(photos.filter((other) => other !== photo))}>Remove</Button>
            </View>
          ))}
        </Row>
      )}
      {photos.length < 10 && (
        <Button
          icon="camera"
          onPress={async () => {
            setProblem('');
            try {
              const photo = await takePhoto();
              if (photo === 'denied') setProblem('Allow the camera for this app in the phone settings.');
              else if (photo) onChange([...photos, photo]);
            } catch (error) {
              console.error('Photo failed', error);
              setProblem('The photo could not be saved. Try again.');
            }
          }}
        >
          {photos.length ? 'Add another photo' : label}
        </Button>
      )}
      {problem !== '' && (
        <T as="small" tone="overdue" role="alert">
          {problem}
        </T>
      )}
    </View>
  );
}
