// Скрытый экран «Диагностика» (долгое нажатие на номер версии). Для проверки Traccar SDK на телефоне.
import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { pendingCount } from '@/face/selfie';
import { APP_VERSION, INGEST_URL, TRACKING } from '@/lib/config';
import { deviceInfo, tokenSuffix } from '@/lib/device';
import { locationProvider } from '@/location';
import { useSession } from '@/state/session';
import { Banner, Body, Button, Card, Screen, Title } from '@/ui/components';
import { colors } from '@/ui/theme';

export default function Diagnostics() {
  const { deviceToken, profile } = useSession();
  const [running, setRunning] = useState<boolean | null>(null);
  const [logs, setLogs] = useState<{ time: number; message: string }[]>([]);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setRunning(await locationProvider.isRunning());
    setLogs(await locationProvider.logs(50));
    setPending(await pendingCount());
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- загрузка асинхронная: состояние меняется после await
    void reload();
    const t = setInterval(() => void reload(), 5000);
    return () => clearInterval(t);
  }, [reload]);

  async function testStart() {
    setError(null);
    if (!deviceToken) return setError('Нет токена устройства — войдите в приложение.');
    try {
      await locationProvider.start(deviceToken, 'тест');
    } catch (e) {
      setError(String((e as Error).message));
    }
    await reload();
  }

  const info = deviceInfo();
  return (
    <Screen>
      <Title>Диагностика</Title>
      <Card>
        <Body>Версия: {APP_VERSION}</Body>
        <Body>Устройство: {info.model}, {info.os}</Body>
        <Body>Сотрудник: {profile?.employee.tab_number ?? '—'}</Body>
        <Body>Токен устройства: {tokenSuffix(deviceToken)}</Body>
        <Body>Сервер трека: {INGEST_URL}</Body>
        <Body>Трек: каждые {TRACKING.intervalSeconds} с / {TRACKING.distanceMeters} м, heartbeat {TRACKING.heartbeatIntervalSeconds} с</Body>
        <Body>Трекер: {running === null ? '…' : running ? 'работает' : 'остановлен'}</Body>
        <Body>Неотправленных фото: {pending}</Body>
      </Card>
      <Banner tone="info">
        Тест без смены: точки уйдут на сервер и попадут в журнал отказов с причиной no_shift — это значит, что доставка работает.
      </Banner>
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <Button title="Старт трекера (тест)" onPress={() => void testStart()} />
      <Button title="Стоп трекера" variant="secondary" onPress={() => void locationProvider.stop().then(reload)} />
      <Card>
        <Body>Журнал SDK (последние {logs.length}):</Body>
        <View>
          {logs.length === 0 ? <Text style={{ color: colors.muted }}>пусто</Text> : null}
          {[...logs].reverse().map((l, i) => (
            <Text key={`${l.time}-${i}`} style={{ fontFamily: 'monospace', fontSize: 12, color: colors.text }}>
              {new Date(l.time).toLocaleTimeString('ru-RU')} {l.message}
            </Text>
          ))}
        </View>
      </Card>
    </Screen>
  );
}
