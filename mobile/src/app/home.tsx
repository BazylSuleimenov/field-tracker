// Главный экран: старт и завершение смены (SPEC §4.3–4.6).
// Порядок старта: селфи → точка → start_shift → трек → загрузка селфи → сверка.
// Порядок конца:  селфи → точка → end_shift → стоп трека → загрузка селфи → сверка.
import NetInfo, { useNetInfo } from '@react-native-community/netinfo';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Pressable, Text, View } from 'react-native';
import { errorMessage } from '@/api/errors';
import { endShift, startShift, type WorkerShift } from '@/api/rpc';
import { flushPending, type PendingSelfie, type SelfieKind, sendSelfie } from '@/face/selfie';
import { APP_VERSION, FIX_TIMEOUT_END_MS, FIX_TIMEOUT_START_MS } from '@/lib/config';
import { deviceInfo } from '@/lib/device';
import { locationProvider } from '@/location';
import { checkAll } from '@/location/checks';
import { getAccurateFix } from '@/location/fix';
import { type Problems, runForegroundChecks, timeLabel } from '@/state/monitor';
import { useSession } from '@/state/session';
import { Banner, Body, Button, Card, Screen, Title } from '@/ui/components';
import { SelfieCamera } from '@/ui/SelfieCamera';
import { colors, space } from '@/ui/theme';

type Phase = 'idle' | 'locating' | 'sending' | 'verifying';
type CameraRequest = { kind: SelfieKind; attempt: number; resolve: (path: string | null) => void } | null;

function elapsed(fromIso: string, now: number): string {
  const min = Math.max(0, Math.floor((now - Date.parse(fromIso)) / 60000));
  return `${Math.floor(min / 60)} ч ${String(min % 60).padStart(2, '0')} мин`;
}

export default function Home() {
  const { profile, deviceToken, refresh, logout } = useSession();
  const net = useNetInfo();
  const [phase, setPhase] = useState<Phase>('idle');
  const [status, setStatus] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'danger' | 'success' | 'warning'; text: string } | null>(null);
  const [problems, setProblems] = useState<Problems | null>(null);
  const [setupWarn, setSetupWarn] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [camera, setCamera] = useState<CameraRequest>(null);
  const busyRef = useRef(false);

  const shift = profile?.active_shift ?? null;
  const retakeMax = profile?.settings.face_retake_max ?? 2;
  const minAccuracy = profile?.settings.min_start_accuracy_m ?? 100;

  // таймер смены
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const foreground = useCallback(async () => {
    if (busyRef.current) return;
    const p = await refresh();
    setProblems(await runForegroundChecks(p?.active_shift ?? null, deviceToken));
    const items = await checkAll();
    setSetupWarn(items.some((i) => i.required && !i.ok));
  }, [refresh, deviceToken]);

  useEffect(() => {
    void foreground();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && void foreground());
    const unsubNet = NetInfo.addEventListener((st) => st.isConnected && void flushPending());
    return () => {
      sub.remove();
      unsubNet();
    };
  }, [foreground]);

  /** Открыть камеру и дождаться фото (null — отмена). */
  const takeSelfie = (kind: SelfieKind, attempt: number) =>
    new Promise<string | null>((resolve) => setCamera({ kind, attempt, resolve }));

  /** Отправка селфи с пересъёмкой, если лицо не найдено. */
  async function sendWithRetakes(first: PendingSelfie) {
    let item = first;
    setPhase('verifying');
    setStatus('Отправляем фото…');
    for (;;) {
      const res = await sendSelfie(item);
      if (res === 'retake' && item.attempt <= retakeMax) {
        setMessage({ tone: 'warning', text: 'Лицо не распознано, переснимите фото.' });
        const path = await takeSelfie(item.kind, item.attempt + 1);
        if (!path) break; // отказался переснимать — фото уже учтено как «лицо не найдено»
        item = { ...item, attempt: item.attempt + 1, localPath: path, createdAt: Date.now() };
        continue;
      }
      setMessage(
        res === 'error'
          ? { tone: 'warning', text: 'Фото отправится автоматически, когда появится связь.' }
          : { tone: 'success', text: 'Фото принято.' },
      );
      break;
    }
  }

  async function onStart() {
    if (!profile || busyRef.current) return;
    if (!deviceToken) return setMessage({ tone: 'danger', text: errorMessage('NO_DEVICE') });
    if (setupWarn) return router.push('/setup');
    busyRef.current = true;
    setMessage(null);
    try {
      const selfie = await takeSelfie('start', 1);
      if (!selfie) return;

      setPhase('locating');
      const fix = await getAccurateFix(minAccuracy, FIX_TIMEOUT_START_MS, (p) =>
        setStatus(`Уточняем местоположение… ${p.accuracy ? `точность ${p.accuracy} м, ` : ''}ещё ${p.secondsLeft} с`));
      if (!fix) return setMessage({ tone: 'danger', text: 'Не удалось определить местоположение. Проверьте, что GPS включён, и выйдите на открытое место.' });

      setPhase('sending');
      setStatus('Начинаем смену…');
      const res = await startShift(fix, deviceToken, deviceInfo());
      if (!res.ok) return setMessage({ tone: 'danger', text: errorMessage(res.error, res.details) });

      try {
        await locationProvider.start(deviceToken, timeLabel(res.shift.started_at));
      } catch (e) {
        setMessage({ tone: 'danger', text: `Смена начата, но трек не запустился: ${(e as Error).message}. Откройте «Проверка настроек».` });
      }
      await refresh();
      await sendWithRetakes({
        employeeId: profile.employee.id, shiftId: res.shift.id, kind: 'start', attempt: 1, localPath: selfie, createdAt: Date.now(),
      });
    } finally {
      busyRef.current = false;
      setPhase('idle');
      setStatus(null);
    }
  }

  async function doEnd(current: WorkerShift) {
    if (!profile || busyRef.current) return;
    busyRef.current = true;
    setMessage(null);
    try {
      const selfie = await takeSelfie('end', 1);
      if (!selfie) return;
      setPhase('locating');
      const fix = await getAccurateFix(minAccuracy, FIX_TIMEOUT_END_MS, (p) => setStatus(`Определяем местоположение… ещё ${p.secondsLeft} с`));

      setPhase('sending');
      setStatus('Завершаем смену…');
      const res = await endShift(current.id, fix);
      if (!res.ok && res.error !== 'NOT_ACTIVE') return setMessage({ tone: 'danger', text: errorMessage(res.error, res.details) });

      await locationProvider.stop();
      await refresh();
      await sendWithRetakes({
        employeeId: profile.employee.id, shiftId: current.id, kind: 'end', attempt: 1, localPath: selfie, createdAt: Date.now(),
      });
    } finally {
      busyRef.current = false;
      setPhase('idle');
      setStatus(null);
    }
  }

  function onEnd() {
    if (!shift) return;
    Alert.alert('Завершить смену?', 'Понадобится фото и текущее местоположение.', [
      { text: 'Отмена', style: 'cancel' },
      { text: 'Завершить', style: 'destructive', onPress: () => void doEnd(shift) },
    ]);
  }

  if (!profile) return null;
  const busy = phase !== 'idle';

  return (
    <Screen>
      <View style={{ gap: space.xs }}>
        <Title>{profile.employee.full_name}</Title>
        <Body muted>
          Табельный {profile.employee.tab_number} · {profile.zone ? `зона «${profile.zone.name}»` : 'зона не назначена'}
        </Body>
        {profile.schedule ? (
          <Body muted>График {profile.schedule.start_time.slice(0, 5)}–{profile.schedule.end_time.slice(0, 5)}</Body>
        ) : null}
      </View>

      {net.isConnected === false ? <Banner tone="danger">Нет интернета. Трек сохраняется в телефоне и отправится позже.</Banner> : null}
      {problems?.gpsOff ? <Banner tone="danger">GPS выключен. Включите геолокацию.</Banner> : null}
      {problems?.noBackground ? <Banner tone="danger">Нет разрешения «Разрешить всегда» — трек не пишется при заблокированном экране.</Banner> : null}
      {shift && problems?.trackerStopped ? <Banner tone="danger">Трек не идёт. Откройте «Проверка настроек».</Banner> : null}
      {problems?.mocked ? <Banner tone="danger">Обнаружена подмена местоположения.</Banner> : null}
      {profile.face_reference_status === 'pending' ? <Banner tone="info">Эталонное фото на проверке у руководителя.</Banner> : null}
      {setupWarn && !shift ? <Banner tone="warning">Не все разрешения выданы — нажмите «Проверка настроек».</Banner> : null}

      <Card>
        {shift ? (
          <>
            <Text style={{ fontSize: 15, color: colors.success, fontWeight: '700' }}>СМЕНА ИДЁТ</Text>
            <Text style={{ fontSize: 32, fontWeight: '800', color: colors.text }}>{elapsed(shift.started_at, now)}</Text>
            <Body muted>Начата в {timeLabel(shift.started_at)}{shift.late_minutes > 0 ? ` · опоздание ${shift.late_minutes} мин` : ''}</Body>
          </>
        ) : (
          <>
            <Text style={{ fontSize: 15, color: colors.muted, fontWeight: '700' }}>СМЕНА НЕ НАЧАТА</Text>
            <Body muted>Нажмите «Начать смену», когда будете в зоне работ.</Body>
          </>
        )}
      </Card>

      {status ? <Banner tone="info">{status}</Banner> : null}
      {message ? <Banner tone={message.tone}>{message.text}</Banner> : null}

      {shift ? (
        <Button big variant="danger" title="Завершить смену" onPress={onEnd} loading={busy} />
      ) : (
        <Button big title="Начать смену" onPress={() => void onStart()} loading={busy} />
      )}

      <Button title="Проверка настроек" variant="secondary" onPress={() => router.push('/setup')} disabled={busy} />
      {!shift ? (
        <Button title="Выйти" variant="secondary" disabled={busy} onPress={() => void logout().then(() => router.replace('/login'))} />
      ) : null}
      <Pressable onLongPress={() => router.push('/diagnostics')}>
        <Text style={{ color: colors.muted, textAlign: 'center' }}>Версия {APP_VERSION}</Text>
      </Pressable>

      {camera ? (
        <SelfieCamera
          key={`${camera.kind}-${camera.attempt}`}
          visible
          title={camera?.kind === 'end' ? 'Фото: конец смены' : 'Фото: начало смены'}
          hint={camera && camera.attempt > 1 ? 'Лицо не распознано. Встаньте лицом к свету, лицо целиком в овале.' : 'Поместите лицо в овал. Снимок через 3 секунды.'}
          onDone={(path) => {
            camera?.resolve(path);
            setCamera(null);
          }}
          onCancel={() => {
            camera?.resolve(null);
            setCamera(null);
          }}
        />
      ) : null}
    </Screen>
  );
}
