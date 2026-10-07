import { useState } from 'react';
import { Notice } from '../components/bits';
import { useAuth } from '../lib/auth';
import { isConfigured } from '../lib/supabase';

// Справа — схема маршрутов: условная карта района с треками бригад.
function RouteArt() {
  return (
    <svg viewBox="0 0 800 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M40 0H0V40" fill="none" stroke="#2a3a40" strokeWidth="1" />
        </pattern>
      </defs>
      <rect width="800" height="800" fill="url(#grid)" />
      <path d="M-20 520 C 140 480, 220 380, 360 400 S 600 520, 820 430" fill="none" stroke="#2f4248" strokeWidth="22" />
      <path d="M260 -20 C 300 160, 240 300, 330 460 S 380 700, 300 820" fill="none" stroke="#2f4248" strokeWidth="14" />
      <rect x="380" y="200" width="250" height="210" fill="#e3a21a" fillOpacity="0.07" stroke="#e3a21a" strokeOpacity="0.55" strokeDasharray="6 6" />
      <polyline points="410,380 440,330 470,350 510,300 560,320 590,260 600,230" fill="none" stroke="#0e7a6e" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round" />
      <polyline points="600,230 650,180 700,170" fill="none" stroke="#c23a2e" strokeWidth="4" strokeLinecap="round" />
      <polyline points="700,170 720,150" fill="none" stroke="#8796a0" strokeWidth="4" strokeDasharray="2 8" strokeLinecap="round" />
      <circle cx="410" cy="380" r="7" fill="#0e7a6e" stroke="#fff" strokeWidth="2" />
      <circle cx="160" cy="610" r="7" fill="#e3a21a" stroke="#fff" strokeWidth="2" />
      <circle cx="520" cy="560" r="7" fill="#0e7a6e" stroke="#fff" strokeWidth="2" />
      <circle cx="720" cy="150" r="7" fill="#c23a2e" stroke="#fff" strokeWidth="2" />
    </svg>
  );
}

export default function Login() {
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(await signIn(email, password));
    setBusy(false);
  }

  return (
    <div className="login">
      <form className="login-form" onSubmit={(e) => void submit(e)}>
        <h1>Контроль смен</h1>
        <p className="dim" style={{ margin: 0 }}>Вход для супервайзеров и администраторов. Сотрудники работают в мобильном приложении.</p>
        {!isConfigured ? <Notice kind="error">Не заданы VITE_SUPABASE_URL и VITE_SUPABASE_ANON_KEY (файл web/.env).</Notice> : null}
        <label className="field"><span>Email</span>
          <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field"><span>Пароль</span>
          <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error ? <Notice kind="error">{error}</Notice> : null}
        <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Входим…' : 'Войти'}</button>
      </form>
      <div className="login-art"><RouteArt /></div>
    </div>
  );
}
