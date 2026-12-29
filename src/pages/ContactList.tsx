import {useCallback, useEffect, useState, useSyncExternalStore} from 'react';
import EvaluationModal from '../components/EvaluationModal';
import {AppContact, EvaluationHistory, googleApi} from '../services/googleApi';
import {googleAuth} from '../services/googleAuth';
import {evaluationWorkflow} from '../services/evaluationSession';
import {hasEvaluationJournal} from '../services/evaluationJournal';

export default function ContactList() {
  const [boundSession] = useState(googleAuth.peekToken);
  const operationState = useSyncExternalStore(evaluationWorkflow.subscribe, evaluationWorkflow.getSnapshot);
  const [contacts, setContacts] = useState<AppContact[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [selectedContact, setSelectedContact] = useState<AppContact | null>(null);
  const [selectedSphere, setSelectedSphere] = useState<'PRIVAT' | 'BUSINESS'>('PRIVAT');

  const loadContacts = useCallback(async () => {
    if (!boundSession || googleAuth.peekToken() !== boundSession) return;
    setIsLoading(true);
    setError(null);
    try {
      const data = await googleApi.fetchContacts(boundSession, () => { if (googleAuth.peekToken() !== boundSession) throw new Error('Session changed'); });
      if (googleAuth.peekToken() === boundSession) setContacts(data);
    } catch (err: unknown) {
      if (err instanceof Error) {
        setError(err.message || 'Fehler beim Laden der Kontakte.');
      } else {
        setError('Fehler beim Laden der Kontakte.');
      }
    } finally {
      setIsLoading(false);
    }
  }, [boundSession]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadContacts();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadContacts]);

  const latest = operationState.kind === 'retry-contact' || operationState.kind === 'durable-pending' ? operationState.latest : undefined;
  const filteredContacts = contacts.map(contact => latest && latest.id === contact.id ? latest : contact)
      .filter((contact) => {
        const fullName = `${contact.firstName} ${contact.lastName}`.toLowerCase();
        const email = contact.email.toLowerCase();
        const search = searchTerm.toLowerCase();
        return fullName.includes(search) || email.includes(search);
      })
      .sort((a, b) => {
        const nameA = `${a.firstName} ${a.lastName}`.trim().toLowerCase();
        const nameB = `${b.firstName} ${b.lastName}`.trim().toLowerCase();
        return nameA.localeCompare(nameB);
      });

  const openEvaluation = (contact: AppContact, sphere: 'PRIVAT' | 'BUSINESS') => {
    if (googleAuth.peekToken() !== boundSession || evaluationWorkflow.getSnapshot().kind !== 'idle') return;
    setSelectedContact(contact);
    setSelectedSphere(sphere);
    setModalOpen(true);
  };

  const handleSaveEvaluation = async (formData: Record<string, string | number>) => {
    if (!selectedContact || googleAuth.peekToken() !== boundSession || evaluationWorkflow.getSnapshot().kind !== 'idle') return;

    try {
      const values = Object.entries(formData)
          .filter(([key]) => key !== 'comment' && key !== 'interval' && key !== 'sphere' && key !== 'timestamp')
          .map(([, val]) => Number(val));

      const sum = values.reduce((a, b) => a + b, 0);
      const maxPossible = values.length * 5;
      const score = maxPossible > 0 ? Math.round((sum / maxPossible) * 100) : 50;

      let tier = 4;
      if (score >= 80) tier = 1;
      else if (score >= 60) tier = 2;
      else if (score >= 40) tier = 3;

      const contactName = `${selectedContact.firstName} ${selectedContact.lastName}`.trim();
      const commentForHistory = formData.comment ? String(formData.comment) : '';
      const commentForTask = formData.comment ? String(formData.comment) : 'Kein Kommentar hinterlegt.';

      const newHistoryItem: EvaluationHistory = {
        timestamp: String(formData.timestamp),
        score,
        tier,
        sphere: formData.sphere as 'PRIVAT' | 'BUSINESS',
        comment: commentForHistory,
        taskId: undefined
      };

      const operation = {
        contactId: selectedContact.id,
        contactName,
        history: newHistoryItem,
        taskComment: commentForTask,
        months: parseInt(String(formData.interval), 10),
        expectedEtag: selectedContact.etag,
      };

      setModalOpen(false);
      setSelectedContact(null);
      const result = await evaluationWorkflow.start(operation, boundSession);
      if (result) applyContact(result);
    } catch {
      setError('Die Evaluierung konnte nicht gestartet werden.');
    }
  };

  const applyContact = (contact: AppContact) => {
    if (googleAuth.peekToken() === boundSession) setContacts(prev => prev.map(c => c.id === contact.id ? contact : c));
  };

  const canResume = (contact: AppContact) => hasEvaluationJournal(contact) || evaluationWorkflow.hasDeferredContact(contact.id, boundSession);

  const leavePending = () => {
    const latest = evaluationWorkflow.leavePending(boundSession);
    if (latest) applyContact(latest);
  };

  const resumeSavedContact = async (id: string) => {
    const result = await evaluationWorkflow.resumeSavedContact(id, boundSession);
    if (result) applyContact(result);
  };

  const resumeContact = async () => {
    const result = await evaluationWorkflow.resumeContact(boundSession);
    if (result) applyContact(result);
  };


  if (!boundSession || googleAuth.peekToken() !== boundSession) {
    return (
        <div className="hero min-h-[60vh] bg-base-100 rounded-3xl border border-base-300 shadow-sm mt-4">
          <div className="hero-content text-center max-w-2xl">
            <div>
              <span className="text-6xl block mb-6 animate-bounce">🔐</span>
              <h1 className="text-4xl md:text-5xl font-extrabold tracking-tight mb-4">
                Login erforderlich
              </h1>
              <p className="py-6 text-lg text-base-content/70">
                Um auf Ihre Kontaktliste zuzugreifen und Evaluierungen starten zu können, müssen Sie sich zunächst sicher mit Ihrem Google-Konto authentifizieren.
              </p>
              <button
                  onClick={() => googleAuth.login()}
                  className="btn btn-primary btn-lg shadow-xl mt-4 font-bold"
              >
                Jetzt mit Google anmelden
              </button>
            </div>
          </div>
        </div>
    );
  }

  return (
      <div className="space-y-6">
        <div className="prose max-w-none flex justify-between items-end">
          <div>
            <h1 className="text-3xl font-extrabold tracking-tight">Google Kontakte</h1>
            <p className="text-base-content/70">
              Wählen Sie einen Kontakt aus, um eine neue Evaluierung (Fragebogen) zu starten.
            </p>
          </div>
          <button onClick={loadContacts} className="btn btn-outline btn-sm shadow-sm" disabled={isLoading}>
            {isLoading ? <span className="loading loading-spinner loading-xs"></span> : 'Kontakte synchronisieren'}
          </button>
        </div>

        {error && <div className="alert alert-error shadow-sm">{error}</div>}
        {operationState.kind === 'idle' && operationState.error === 'preflight' && (
          <div className="alert alert-error" role="alert">Der Kontakt konnte nicht sicher geladen werden oder war nicht mehr aktuell. Bitte synchronisieren, vorhandene Vorgänge prüfen und erneut versuchen.</div>
        )}
        {operationState.kind === 'working' && (
          <div className="alert" role="status">Evaluierung für {operationState.contactName} wird gespeichert …</div>
        )}
        {operationState.kind === 'durable-pending' && (
          <div className="alert alert-warning flex flex-wrap" role="alert">
            <div>
              <p>Für {operationState.journal.operation.contactName} ist eine Bewertung noch offen.</p>
              <p>Gespeicherte Vorgänge werden beim erneuten Prüfen sicher fortgesetzt. Bei unklarem Aufgabenergebnis wird nur nach der vorhandenen Aufgabe gesucht, niemals automatisch eine zweite erstellt.</p>
              <p>Falls keine eindeutige Aufgabe gefunden wird, bleibt der Vorgang absichtlich offen. Bitte in Google Tasks prüfen und später erneut prüfen.</p>
            </div>
            <div className="flex gap-2 flex-wrap">
              <button type="button" className="btn btn-sm" onClick={() => void resumeContact()}>Vorgang prüfen und fortsetzen</button>
              <button type="button" className="btn btn-sm btn-outline" onClick={leavePending}>Offen lassen und andere Kontakte bearbeiten</button>
            </div>
          </div>
        )}
        {operationState.kind === 'retry-contact' && (
          <div className="alert alert-warning flex flex-wrap" role="alert">
            <div>
              <p>Die Aufgabe für {operationState.pending.operation.contactName} wurde erstellt, aber die Bewertung konnte nicht sicher gespeichert werden.</p>
              <p>Der Kontakt wird vor dem erneuten Speichern neu geladen. Dabei wird keine weitere Aufgabe erstellt.</p>
              <p>Bitte die Seite bis zum Abschluss nicht neu laden.</p>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => void resumeContact()}>Bewertung erneut speichern</button>
          </div>
        )}
        {operationState.kind === 'uncertain-task' && (
          <div className="alert alert-warning" role="alert">
            Für {operationState.contactName} ist unklar, ob Google die Aufgabe erstellt hat. Bitte zuerst in Google Tasks kontrollieren. Es wird keine weitere Aufgabe automatisch erstellt. Die Evaluierung bleibt bis zur manuellen Klärung und einem Neuladen der Seite gesperrt.
          </div>
        )}

        <div className="bg-base-100 p-6 rounded-2xl shadow-md border border-base-300 space-y-4">
          <div className="w-full max-w-md">
            <input
                type="text"
                placeholder="🔍 Kontakte nach Name oder E-Mail durchsuchen..."
                className="input input-bordered w-full bg-base-200/50 focus:bg-base-100 transition-colors"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>

          <div className="overflow-x-auto w-full">
            <table className="table w-full">
              <thead>
              <tr className="text-sm border-b-2 border-base-300 bg-base-200/30">
                <th className="rounded-tl-lg">Name</th>
                <th>E-Mail-Adresse</th>
                <th>Letzte Evaluierung</th>
                <th className="text-right rounded-tr-lg">Aktionen (Fragebogen starten)</th>
              </tr>
              </thead>
              <tbody>
              {isLoading && contacts.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="text-center py-12">
                      <span className="loading loading-spinner loading-lg text-primary"></span>
                    </td>
                  </tr>
              ) : filteredContacts.length > 0 ? (
                  filteredContacts.map((contact) => {
                    const latestEval = contact.evaluationHistory[0];

                    return (
                        <tr key={contact.id} className="hover:bg-base-200/50 border-b border-base-200 transition-colors group">
                          <td>
                            <div className="font-bold text-base-content text-base">
                              {`${contact.firstName} ${contact.lastName}`.trim()}
                            </div>
                          </td>
                          <td className="text-base-content/70 font-mono text-sm">
                            {contact.email}
                          </td>
                          <td>
                            {latestEval ? (
                                <div className="flex flex-col items-start gap-1.5">
                            <span className={`badge font-bold py-3 px-3 shadow-xs whitespace-nowrap ${
                                latestEval.sphere === 'PRIVAT' ? 'badge-primary text-primary-content' : 'badge-secondary text-secondary-content'
                            }`}>
                              {latestEval.sphere === 'PRIVAT' ? '🤗 Privat' : '💼 Business'} - Stufe {latestEval.tier} ({latestEval.score}%)
                            </span>
                                  {latestEval.comment && (
                                      <span className="text-xs text-base-content/60 max-w-xs truncate italic" title={latestEval.comment}>
                                        „{latestEval.comment}“
                                      </span>
                                  )}
                                </div>
                            ) : (
                                <span className="badge badge-neutral badge-outline font-semibold py-3 px-3 whitespace-nowrap">Noch unbewertet</span>
                            )}
                          </td>
                          <td className="text-right align-middle">
                            <div className="inline-flex gap-2">
                              {canResume(contact) && (
                                <button type="button" className="btn btn-warning btn-sm" disabled={operationState.kind !== 'idle'} onClick={() => void resumeSavedContact(contact.id)}>Offenen Vorgang fortsetzen</button>
                              )}
                              <button
                                  onClick={() => openEvaluation(contact, 'BUSINESS')}
                                  disabled={operationState.kind !== 'idle' || canResume(contact)}
                                  className="btn btn-sm btn-secondary btn-outline shadow-sm hover:scale-105 transition-transform"
                                  title="Business Netzwerk evaluieren"
                              >
                                <span>💼</span> Business evaluieren
                              </button>
                              <button
                                  onClick={() => openEvaluation(contact, 'PRIVAT')}
                                  disabled={operationState.kind !== 'idle' || canResume(contact)}
                                  className="btn btn-sm btn-primary btn-outline shadow-sm hover:scale-105 transition-transform"
                                  title="Privates Netzwerk evaluieren"
                              >
                                <span>🤗</span> Privat evaluieren
                              </button>
                            </div>
                          </td>
                        </tr>
                    );
                  })
              ) : (
                  <tr>
                    <td colSpan={4} className="text-center py-12 text-base-content/50 italic bg-base-200/20">
                      Keine passenden Kontakte gefunden.
                    </td>
                  </tr>
              )}
              </tbody>
            </table>
          </div>
        </div>

        {selectedContact && (
            <EvaluationModal
                isOpen={modalOpen}
                contactName={`${selectedContact.firstName} ${selectedContact.lastName}`.trim()}
                sphere={selectedSphere}
                onClose={() => {
                  setModalOpen(false);
                  setSelectedContact(null);
                }}
                onSave={handleSaveEvaluation}
            />
        )}
      </div>
  );
}