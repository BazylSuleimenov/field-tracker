// «Проверка настроек»: разрешения по шагам, с объяснением ДО системного запроса (SPEC §4.2 п. 3).
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { acknowledgeBattery, batteryTips, type CheckItem, checkAll, fix } from '@/location/checks';
import { Banner, Body, Button, Card, Screen, styles as ui, Title } from '@/ui/components';
import { colors, space } from '@/ui/theme';

export default function Setup() {
  const [items, setItems] = useState<CheckItem[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const reload = useCallback(async () => setItems(await checkAll()), []);
  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  async function onFix(item: CheckItem) {
    setBusy(item.key);
    try {
      await fix(item.key);
    } finally {
      setBusy(null);
      await reload();
    }
  }

  const allRequired = items.length > 0 && items.every((i) => i.ok || !i.required);
  // «Разрешить всегда» можно запросить только после обычного разрешения геолокации
  const locationOk = items.find((i) => i.key === 'location')?.ok ?? false;

  return (
    <Screen>
      <Title>Проверка настроек</Title>
      <Body muted>Чтобы трек писался весь рабочий день, телефону нужны эти разрешения. Местоположение передаётся только во время смены.</Body>
      {items.map((item) => (
        <Card key={item.key}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <Text style={{ fontSize: 20, color: item.ok ? colors.success : item.required ? colors.danger : colors.warning }}>
              {item.ok ? '●' : '○'}
            </Text>
            <Text style={[ui.body, { fontWeight: '600', flex: 1 }]}>{item.title}</Text>
          </View>
          <Body muted>{item.why}</Body>
          {item.key === 'background' && !item.ok ? (
            <Banner tone="info">Откроется системный экран. Выберите «Разрешить в любом режиме» (или «Всегда»).</Banner>
          ) : null}
          {item.key === 'battery' && !item.ok ? (
            <>
              <Banner tone="info">{batteryTips()}</Banner>
              <Button title="Открыть настройки батареи" variant="secondary" onPress={() => void onFix(item)} />
              <Button title="Я отключил(а) ограничения" onPress={() => void acknowledgeBattery().then(reload)} />
            </>
          ) : !item.ok ? (
            <Button title="Исправить" onPress={() => void onFix(item)} loading={busy === item.key} disabled={item.key === 'background' && !locationOk} />
          ) : null}
        </Card>
      ))}
      <Button title="Готово" onPress={() => router.replace('/')} disabled={!allRequired} />
    </Screen>
  );
}
