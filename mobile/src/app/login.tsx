import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text } from 'react-native';
import { errorMessage } from '@/api/errors';
import { isValidPin, isValidTab, signIn } from '@/lib/auth';
import { APP_VERSION } from '@/lib/config';
import { supabase } from '@/lib/supabase';
import { useSession } from '@/state/session';
import { Banner, Body, Button, Field, Screen, Title } from '@/ui/components';
import { colors } from '@/ui/theme';

export default function Login() {
  const { completeLogin, logoutReason } = useSession();
  const [tab, setTab] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    if (!isValidTab(tab)) return setError('Введите табельный номер');
    if (!isValidPin(pin)) return setError('PIN — 6 цифр');
    setBusy(true);
    try {
      const res = await signIn(tab, pin);
      if (!res.ok) return setError(res.message);
      const done = await completeLogin();
      if (!done.ok) {
        await supabase.auth.signOut();
        return setError(done.message ?? 'Не удалось войти');
      }
      router.replace('/');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title>Контроль смен</Title>
      <Body muted>Войдите по табельному номеру и PIN, который выдал руководитель.</Body>
      <Field label="Табельный номер" value={tab} onChangeText={setTab} autoCapitalize="characters" autoCorrect={false} keyboardType="default" />
      <Field label="PIN" value={pin} onChangeText={(v) => setPin(v.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" secureTextEntry maxLength={6} />
      {error ? <Banner tone="danger">{error}</Banner> : null}
      {!error && logoutReason ? <Banner tone="warning">{errorMessage(logoutReason)}</Banner> : null}
      <Button title="Войти" onPress={() => void submit()} loading={busy} />
      <Pressable onLongPress={() => router.push('/diagnostics')}>
        <Text style={{ color: colors.muted, textAlign: 'center' }}>Версия {APP_VERSION}</Text>
      </Pressable>
    </Screen>
  );
}
