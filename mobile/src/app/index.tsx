// Маршрутизатор: куда отправить пользователя в зависимости от состояния.
import { Redirect, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { errorMessage } from '@/api/errors';
import { isConfigured } from '@/lib/config';
import { checkAll } from '@/location/checks';
import { useSession } from '@/state/session';
import { Banner, Body, Button, Screen, Title } from '@/ui/components';
import { colors } from '@/ui/theme';

export default function Index() {
  const { ready, session, profile, profileError, refresh, logout } = useSession();
  const [setupOk, setSetupOk] = useState<boolean | null>(null);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      checkAll().then((items) => alive && setSetupOk(items.every((i) => i.ok || !i.required)));
      return () => {
        alive = false;
      };
    }, []),
  );

  if (!isConfigured()) {
    return (
      <Screen>
        <Title>Приложение не настроено</Title>
        <Body>Нет адреса сервера (EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY). Соберите приложение заново с настройками.</Body>
      </Screen>
    );
  }

  if (!ready || (session && !profile && !profileError) || setupOk === null) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  if (!session) return <Redirect href="/login" />;

  if (!profile) {
    return (
      <Screen>
        <Title>Нет связи</Title>
        <Banner tone="warning">{errorMessage(profileError ?? 'NETWORK')}</Banner>
        <Button title="Повторить" onPress={() => void refresh()} />
        {profileError === 'AUTH' || profileError === 'INACTIVE' ? (
          <Button title="Выйти" variant="secondary" onPress={() => void logout()} />
        ) : null}
      </Screen>
    );
  }

  if (!profile.employee.pd_consent || !profile.employee.bio_consent) return <Redirect href="/consent" />;
  if (!profile.face_reference_status || profile.face_reference_status === 'rejected') return <Redirect href="/reference" />;
  if (!setupOk && !profile.active_shift) return <Redirect href="/setup" />;
  return <Redirect href="/home" />;
}
