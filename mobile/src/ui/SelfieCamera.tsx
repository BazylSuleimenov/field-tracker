// Камера для селфи: только фронтальная камера, без галереи. Овал-рамка, отсчёт 3 с.
// confirm=true — предпросмотр с «Переснять / Отправить» (эталон); иначе фото отдаётся сразу (смена).
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState } from 'react';
import { ActivityIndicator, Image, Modal, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { prepareSelfie } from '@/face/selfie';
import { Button } from './components';
import { colors, space } from './theme';

interface Props {
  visible: boolean;
  title: string;
  hint?: string;
  confirm?: boolean;
  onDone: (localPath: string) => void;
  onCancel: () => void;
}

export function SelfieCamera({ visible, title, hint, confirm, onDone, onCancel }: Props) {
  // Родитель монтирует компонент заново при каждом открытии, поэтому сброс состояния не нужен.
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function shoot() {
    for (let n = 3; n > 0; n--) {
      setCountdown(n);
      await new Promise((r) => setTimeout(r, 1000));
    }
    setCountdown(null);
    if (!cameraRef.current) return;
    setBusy(true);
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.8 });
      if (!photo) return;
      const local = await prepareSelfie(photo.uri, photo.width, photo.height);
      if (confirm) setPreview(local);
      else onDone(local);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onCancel}>
      <SafeAreaView style={s.wrap}>
        <Text style={s.title}>{title}</Text>
        {hint ? <Text style={s.hint}>{hint}</Text> : null}

        {!permission?.granted ? (
          <View style={s.center}>
            <Text style={s.hint}>Нужен доступ к камере.</Text>
            <Button title="Разрешить камеру" onPress={() => void requestPermission()} />
          </View>
        ) : preview ? (
          <Image source={{ uri: preview }} style={s.preview} resizeMode="cover" />
        ) : (
          <View style={s.cameraBox}>
            <CameraView ref={cameraRef} style={StyleSheet.absoluteFill} facing="front" onCameraReady={() => setReady(true)} />
            <View pointerEvents="none" style={s.overlay}>
              <View style={s.oval} />
              {countdown !== null ? <Text style={s.countdown}>{countdown}</Text> : null}
            </View>
            {busy ? <ActivityIndicator style={StyleSheet.absoluteFill} size="large" color="#fff" /> : null}
          </View>
        )}

        <View style={s.actions}>
          {preview ? (
            <>
              <Button title="Отправить" onPress={() => onDone(preview)} />
              <Button title="Переснять" variant="secondary" onPress={() => setPreview(null)} />
            </>
          ) : permission?.granted ? (
            <Button title={countdown !== null ? 'Смотрите в камеру…' : 'Сделать фото'} onPress={() => void shoot()} disabled={!ready || countdown !== null || busy} />
          ) : null}
          <Button title="Отмена" variant="secondary" onPress={onCancel} disabled={busy} />
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: '#0B0F14', padding: space.lg, gap: space.md },
  title: { color: '#fff', fontSize: 22, fontWeight: '700' },
  hint: { color: '#C9D1DC', fontSize: 15, lineHeight: 20 },
  center: { flex: 1, justifyContent: 'center', gap: space.lg },
  cameraBox: { flex: 1, borderRadius: 20, overflow: 'hidden', backgroundColor: '#000' },
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  oval: { width: '68%', aspectRatio: 0.78, borderRadius: 999, borderWidth: 3, borderColor: 'rgba(255,255,255,0.9)' },
  countdown: { position: 'absolute', color: '#fff', fontSize: 72, fontWeight: '800' },
  preview: { flex: 1, borderRadius: 20, backgroundColor: colors.text },
  actions: { gap: space.sm },
});
