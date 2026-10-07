import { useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { useAuth } from '../lib/auth';
import { supabase } from '../lib/supabase';

const LINKS = [
  { to: '/online', label: 'Онлайн' },
  { to: '/shifts', label: 'Смены' },
  { to: '/track', label: 'Трек' },
  { to: '/timesheet', label: 'Табель' },
  { to: '/references', label: 'Эталоны лиц', badge: 'refs' as const },
  { to: '/zones', label: 'Зоны' },
  { to: '/employees', label: 'Сотрудники' },
];

export function Layout() {
  const { me, signOut } = useAuth();
  const [pendingRefs, setPendingRefs] = useState(0);

  useEffect(() => {
    const load = () =>
      supabase.from('face_references').select('id', { count: 'exact', head: true }).eq('status', 'pending')
        .then(({ count }) => setPendingRefs(count ?? 0));
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="app">
      <aside className="rail">
        <div className="rail-brand">
          Контроль смен
          <small>панель супервайзера</small>
        </div>
        <nav aria-label="Разделы">
          {LINKS.map((l) => (
            <NavLink key={l.to} to={l.to} className={({ isActive }) => `rail-link${isActive ? ' active' : ''}`}>
              {l.label}
              {l.badge === 'refs' && pendingRefs > 0 ? <span className="rail-count" aria-label={`на проверке: ${pendingRefs}`}>{pendingRefs}</span> : null}
            </NavLink>
          ))}
        </nav>
        <div className="rail-foot">
          {me?.full_name}
          <br />
          {me?.role === 'admin' ? 'администратор' : 'супервайзер'}
          <br />
          <button type="button" onClick={() => void signOut()}>Выйти</button>
        </div>
      </aside>
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}

export function PageHead({ title, sub, children }: { title: string; sub?: string; children?: React.ReactNode }) {
  return (
    <header className="page-head">
      <div style={{ marginRight: 'auto' }}>
        <h1>{title}</h1>
        {sub ? <div className="sub">{sub}</div> : null}
      </div>
      {children}
    </header>
  );
}
