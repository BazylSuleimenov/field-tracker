import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { Layout } from './components/Layout';
import { AuthProvider, useAuth } from './lib/auth';
import Employees from './pages/Employees';
import Login from './pages/Login';
import Online from './pages/Online';
import References from './pages/References';
import Shifts from './pages/Shifts';
import Timesheet from './pages/Timesheet';
import Track from './pages/Track';
import Zones from './pages/Zones';

function Gate() {
  const { ready, session, me } = useAuth();
  if (!ready) return <div className="empty">Загрузка…</div>;
  if (!session || !me) return <Login />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/online" element={<Online />} />
        <Route path="/shifts" element={<Shifts />} />
        <Route path="/track" element={<Track />} />
        <Route path="/timesheet" element={<Timesheet />} />
        <Route path="/references" element={<References />} />
        <Route path="/zones" element={<Zones />} />
        <Route path="/employees" element={<Employees />} />
        <Route path="*" element={<Navigate to="/online" replace />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Gate />
      </AuthProvider>
    </BrowserRouter>
  );
}
