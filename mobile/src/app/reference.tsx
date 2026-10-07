import { router } from 'expo-router';
import { useState } from 'react';
import { submitReference } from '@/face/selfie';
import { useSession } from '@/state/session';
import { Banner, Body, Button, Card, Screen, Title } from '@/ui/components';
import { SelfieCamera } from '@/ui/SelfieCamera';

export default function Reference() {
  const { profile, refresh } = useSession();
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rejected = profile?.face_reference_status === 'rejected';

  async function onPhoto(localPath: string) {
    setCamera(false);
    if (!profile) return;
    setBusy(true);
    setError(null);
    try {
      const res = await submitReference(profile.employee.id, localPath);
      if (!res.ok) return setError(res.message ?? 'Ошибка');
      await refresh();
      router.replace('/');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title>Эталонное фото</Title>
      {rejected ? <Banner tone="warning">Руководитель отклонил прошлое фото. Сделайте новое.</Banner> : null}
      <Body>С этим фото система будет сравнивать ваши селфи при начале и конце смены. Руководитель проверит его в панели.</Body>
      <Card>
        <Body>• Хороший свет, лицо без тени</Body>
        <Body>• Без очков, кепки и капюшона</Body>
        <Body>• Лицо целиком в овале, смотрите прямо</Body>
        <Body>• В кадре только вы</Body>
      </Card>
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <Button title="Сделать фото" onPress={() => setCamera(true)} loading={busy} />
      {camera ? (
        <SelfieCamera
          visible
          confirm
          title="Эталонное фото"
          hint="Поместите лицо в овал. Снимок через 3 секунды после нажатия."
          onDone={(p) => void onPhoto(p)}
          onCancel={() => setCamera(false)}
        />
      ) : null}
    </Screen>
  );
}
