import { router } from 'expo-router';
import { useState } from 'react';
import { acceptConsent } from '@/api/rpc';
import { errorMessage } from '@/api/errors';
import { BIO_CONSENT_TEXT, BIO_CONSENT_TITLE, PD_CONSENT_TEXT, PD_CONSENT_TITLE } from '@/content/consents';
import { useSession } from '@/state/session';
import { Banner, Body, Button, Card, Checkbox, Screen, Title } from '@/ui/components';

export default function Consent() {
  const { profile, refresh, logout } = useSession();
  const [pd, setPd] = useState(profile?.employee.pd_consent ?? false);
  const [bio, setBio] = useState(profile?.employee.bio_consent ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      for (const kind of ['pd', 'biometric'] as const) {
        const res = await acceptConsent(kind);
        if (!res.ok) return setError(errorMessage(res.error));
      }
      await refresh();
      router.replace('/');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title>Согласия</Title>
      <Body muted>Без обоих согласий начать смену нельзя.</Body>
      <Card>
        <Body>{PD_CONSENT_TITLE}</Body>
        <Body muted>{PD_CONSENT_TEXT}</Body>
        <Checkbox checked={pd} onToggle={() => setPd(!pd)} label="Согласен(на) на обработку персональных данных" />
      </Card>
      <Card>
        <Body>{BIO_CONSENT_TITLE}</Body>
        <Body muted>{BIO_CONSENT_TEXT}</Body>
        <Checkbox checked={bio} onToggle={() => setBio(!bio)} label="Согласен(на) на обработку фото лица" />
      </Card>
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <Button title="Продолжить" onPress={() => void submit()} disabled={!pd || !bio} loading={busy} />
      <Button title="Выйти" variant="secondary" onPress={() => void logout().then(() => router.replace('/login'))} />
    </Screen>
  );
}
