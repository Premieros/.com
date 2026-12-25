import { useAuth } from '@/context/AuthContext';
import { LoginSurface } from './LoginSurface';

export function LoginPage() {
  const { signIn, signInWithUsername } = useAuth();
  return <LoginSurface signIn={signIn} signInWithUsername={signInWithUsername} />;
}
