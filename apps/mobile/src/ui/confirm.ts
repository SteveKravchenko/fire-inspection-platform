import { Alert } from 'react-native';

export const confirm = (title: string, text: string, yes: string): Promise<boolean> =>
  new Promise((resolve) =>
    Alert.alert(
      title,
      text,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: yes, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
