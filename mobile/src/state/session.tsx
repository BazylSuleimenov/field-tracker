// Сессия, профиль и токен устройства — общий контекст приложения.
import type { Session } from '@supabase/supabase-js';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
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

  const refresh = useCallback(async () => {
    const res = await getMyProfile();
    if (res.ok) {
      setProfile(res);
      setProfileError(null);
      return res;
    }
    setProfileError(res.error);
    return null;
  }, []);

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
    () => ({ ready, session, profile, profileError, deviceToken, refresh, completeLogin, logout }),
    [ready, session, profile, profileError, deviceToken, refresh, completeLogin, logout],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession вне SessionProvider');
  return v;
}
