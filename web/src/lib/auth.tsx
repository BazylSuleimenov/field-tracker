import type { Session } from '@supabase/supabase-js';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { supabase } from './supabase';
import type { Role } from './types';

interface Me {
  id: string;
  full_name: string;
  role: Role;
}

interface AuthState {
  ready: boolean;
  session: Session | null;
  me: Me | null;
  isAdmin: boolean;
  signIn: (email: string, password: string) => Promise<string | null>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

async function loadMe(uid: string): Promise<Me | null> {
  const { data } = await supabase.from('employees').select('id, full_name, role, is_active').eq('id', uid).maybeSingle();
  if (!data || !data.is_active) return null;
  return { id: data.id, full_name: data.full_name, role: data.role };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      setSession(data.session);
      if (data.session) setMe(await loadMe(data.session.user.id));
      setReady(true);
    });
    const { data } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s);
      if (!s) setMe(null);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  async function signIn(email: string, password: string): Promise<string | null> {
    const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error || !data.user) return /invalid/i.test(error?.message ?? '') ? 'Неверный email или пароль' : `Не удалось войти: ${error?.message}`;
    const profile = await loadMe(data.user.id);
    if (!profile || profile.role === 'worker') {
      await supabase.auth.signOut();
      return 'Панель доступна только супервайзерам и администраторам.';
    }
    setMe(profile);
    return null;
  }

  async function signOut() {
    await supabase.auth.signOut();
    setMe(null);
  }

  return (
    <Ctx.Provider value={{ ready, session, me, isAdmin: me?.role === 'admin', signIn, signOut }}>{children}</Ctx.Provider>
  );
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth вне AuthProvider');
  return v;
}
