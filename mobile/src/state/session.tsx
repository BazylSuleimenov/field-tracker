// Сессия, профиль и токен устройства — общий контекст приложения.
import type { Session } from '@supabase/supabase-js';
import { router } from 'expo-router';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { getMyProfile, type Profile, registerDevice } from '@/api/rpc';
import { clearDeviceToken, deviceInfo, getDeviceToken, getInstallId, setDeviceToken } from '@/lib/device';
import { supabase } from '@/lib/supabase';
import { locationProvider } from '@/location';

interface SessionState {
  ready: boolean;
  session: Session | null;
  profile: Profile | null;
  profileError: string | null;
  deviceToken: string | null;
  /** Почему сессию закрыли без участия сотрудника (код для errorMessage), например DEVICE_REVOKED. */
  logoutReason: string | null;
  refresh: () => Promise<Profile | null>;
  /** После входа: привязать устройство и загрузить профиль. */
  completeLogin: () => Promise<{ ok: boolean; message?: string }>;
  logout: () => Promise<void>;
}

const Ctx = createContext<SessionState | null>(null);

async function bindDevice(): Promise<string | null> {
  const info = deviceInfo();
  const res = await registerDevice(await getInstallId(), info.model, info.os, info.app_version);
  if (!res.ok) return null;
  await setDeviceToken(res.device_token);
  return res.device_token;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [deviceToken, setToken] = useState<string | null>(null);
  const [logoutReason, setLogoutReason] = useState<string | null>(null);
  const readyRef = useRef(false);

  /** Выход без участия сотрудника. Трекер останавливаем: со старым токеном его точки всё равно отклоняются. */
  const forceLogout = useCallback(async (reason: string) => {
    await locationProvider.stop();
    await clearDeviceToken();
    await supabase.auth.signOut();
    setProfile(null);
    setProfileError(null);
    setToken(null);
    setLogoutReason(reason);
    // при запуске приложения навигация ещё не готова — туда отправит index (сессии нет → /login)
    if (readyRef.current) {
      try {
        router.replace('/login');
      } catch {
        // экран входа откроется через index
      }
    }
  }, []);

  const refresh = useCallback(async () => {
    const res = await getMyProfile(await getDeviceToken());
    if (res.ok) {
      if (res.device_active === false) {
        await forceLogout('DEVICE_REVOKED');
        return null;
      }
      setProfile(res);
      setProfileError(null);
      return res;
    }
    setProfileError(res.error);
    return null;
  }, [forceLogout]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const { data } = await supabase.auth.getSession();
      if (!alive) return;
      setSession(data.session);
      if (data.session) {
        let token = await getDeviceToken();
        if (!token) token = await bindDevice();
        setToken(token);
        await refresh();
      }
      readyRef.current = true;
      setReady(true);
    })();
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, [refresh]);

  const completeLogin = useCallback(async () => {
    const token = await bindDevice();
    if (!token) return { ok: false, message: 'Не удалось привязать устройство. Проверьте интернет.' };
    setToken(token);
    const p = await refresh();
    if (!p) return { ok: false, message: 'Не удалось загрузить профиль.' };
    setLogoutReason(null);
    if (p.employee.role !== 'worker') {
      return { ok: false, message: 'Приложение для полевых сотрудников. Руководителям — веб-панель.' };
    }
    return { ok: true };
  }, [refresh]);

  const logout = useCallback(async () => {
    // трекер обязательно останавливаем: иначе после перезагрузки SDK запустит его сам
    await locationProvider.stop();
    await clearDeviceToken();
    await supabase.auth.signOut();
    setProfile(null);
    setToken(null);
  }, []);

  const value = useMemo(
    () => ({ ready, session, profile, profileError, deviceToken, logoutReason, refresh, completeLogin, logout }),
    [ready, session, profile, profileError, deviceToken, logoutReason, refresh, completeLogin, logout],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession вне SessionProvider');
  return v;
}
