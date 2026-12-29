import { useEffect, useSyncExternalStore } from 'react';
import { Routes, Route, Link } from 'react-router-dom';
import Dashboard from './pages/Dashboard';
import ContactList from './pages/ContactList';
import { googleAuth } from './services/googleAuth';
import { evaluationWorkflow } from './services/evaluationSession';

export default function App() {
  const session = useSyncExternalStore(googleAuth.subscribeSession, googleAuth.getSessionSnapshot);
  const isAuthenticated = session.authenticated;
  const operation = useSyncExternalStore(evaluationWorkflow.subscribe, evaluationWorkflow.getSnapshot);

  useEffect(() => {
    googleAuth.initialize();
  }, []);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (evaluationWorkflow.getSnapshot().kind !== 'working') return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  return (
    <div className="min-h-screen bg-base-200 text-base-content flex flex-col">
      <header className="navbar bg-base-100 shadow-sm px-4 border-b border-base-300">
        <div className="flex-1">
          <Link to="/" className="btn btn-ghost text-xl font-bold tracking-wide">
            🕸️ Network Tracker
          </Link>
          {isAuthenticated ? (
            <span className="badge badge-success gap-1 ml-2 font-semibold text-xs">
              <span className="h-1.5 w-1.5 rounded-full bg-base-100 animate-pulse"></span>
              Google Verbunden
            </span>
          ) : (
            <span className="badge badge-error gap-1 ml-2 font-semibold text-xs text-white">
              Getrennt
            </span>
          )}
        </div>
        <div className="flex-none gap-4">
          <ul className="menu menu-horizontal px-1 gap-2 font-medium">
            <li>
              <Link to="/" className="rounded-lg">Dashboard</Link>
            </li>
            <li>
              <Link to="/contacts" className="rounded-lg">Kontaktliste</Link>
            </li>
          </ul>

          <div className="border-l border-base-300 pl-4">
            {isAuthenticated ? (
              <button 
                onClick={() => googleAuth.logout()} 
                className="btn btn-sm btn-outline btn-error font-semibold"
              >
                Abmelden
              </button>
            ) : (
              <button 
                onClick={() => googleAuth.login()}
                disabled={session.status === 'authorizing'} 
                className="btn btn-sm btn-primary font-semibold shadow-xs"
              >
                Mit Google anmelden
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 container mx-auto p-4 md:p-6">
        {session.status === 'error' && <div className="alert alert-error mb-4" role="alert">Google-Anmeldung fehlgeschlagen oder erforderliche Freigaben fehlen. Bitte erneut versuchen.</div>}
        {operation.kind !== 'idle' && (
          <div className="alert alert-warning mb-4" role="status">
            {operation.kind === 'blocked-session'
              ? 'Die ursprüngliche Anmeldesitzung ist nicht mehr aktiv. Ein laufender Vorgang bleibt im ursprünglichen Konto erhalten.'
              : 'Ein Vorgang ist noch offen. Gespeicherte Vorgänge können später in der Kontaktliste fortgesetzt werden. '}
            {operation.kind === 'blocked-session' && isAuthenticated && (
              <button type="button" className="btn btn-sm" onClick={() => evaluationWorkflow.releaseBlockedView(googleAuth.peekToken())}>Aktuelle Kontoansicht öffnen</button>
            )}
            <Link className="link" to="/contacts">Zur Kontaktliste</Link>
          </div>
        )}
        <Routes>
          <Route path="/" element={<Dashboard key={session.revision} />} />
          <Route path="/contacts" element={<ContactList key={session.revision} />} />
        </Routes>
      </main>
    </div>
  );
}