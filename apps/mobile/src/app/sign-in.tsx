import { APP_NAME } from '@fip/core';
import { View } from 'react-native';
import { Icon } from '../ui/icon';
import { Screen, T } from '../ui/kit';
import { SignInForm } from '../ui/sign-in-form';

export default function SignIn() {
  return (
    <Screen>
      <View style={{ paddingTop: 40, paddingBottom: 12, gap: 14 }}>
        <View
          style={{
            width: 56,
            height: 56,
            borderRadius: 5,
            backgroundColor: '#FFD02E',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon name="check" size={34} color="#15181B" />
        </View>
        <T as="title">{APP_NAME}</T>
        <T tone="ink2">Sign in once with a connection. After that the app also works without one.</T>
      </View>
      <SignInForm />
    </Screen>
  );
}
