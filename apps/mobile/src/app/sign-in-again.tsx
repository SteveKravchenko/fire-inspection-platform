import { goBack, Notice, Screen } from '../ui/kit';
import { SignInForm } from '../ui/sign-in-form';

export default function SignInAgain() {
  return (
    <Screen title="Sign in again">
      <Notice kind="info">
        Your session has ended. Your work is safe on this phone and is sent after you sign in.
      </Notice>
      <SignInForm onDone={goBack} />
    </Screen>
  );
}
