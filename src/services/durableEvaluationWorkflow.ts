import type { AppContact, EvaluationHistory } from './googleApi';
import type { EvaluationOperation, EvaluationState, WorkflowApi } from './evaluationWorkflow';
import { buildContactUpdate } from './contactUpdate.ts';
import { readEvaluationJournal, type EvaluationJournal } from './evaluationJournal.ts';

/** Google Tasks preserves the due date's UTC calendar day, not its time. */
export function evaluationDueDate(timestamp: string, months: number): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime()) || ![3, 6, 12].includes(months)) throw new Error('Invalid evaluation due date');
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, end));
  date.setUTCHours(0, 0, 0, 0);
  return date.toISOString();
}

type DeferredEvaluation = { journal: EvaluationJournal; knownTaskId?: string; latest?: AppContact };

/** Contact-source-etag CAS is the distributed reservation; never replay a posting journal. */
export class DurableEvaluationWorkflow {
  private state: EvaluationState = { kind: 'idle' };
  private readonly listeners = new Set<() => void>();
  private readonly deferred = new Map<string, DeferredEvaluation>();
  private readonly api: WorkflowApi;
  private readonly makeId: () => string;

  constructor(api: WorkflowApi, makeId = () => crypto.randomUUID()) {
    this.api = api;
    this.makeId = makeId;
  }

  getSnapshot = (): EvaluationState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(state: EvaluationState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  private complete(contact: AppContact): AppContact {
    this.deferred.delete(contact.id);
    this.publish({ kind: 'idle' });
    return contact;
  }

  private async write(contact: AppContact, journal: EvaluationJournal | null, history = contact.evaluationHistory): Promise<AppContact> {
    const metadata = await this.api.updateContactHistory(contact, history, journal ? JSON.stringify(journal) : null);
    return { ...contact, ...metadata, evaluationHistory: history };
  }

  private alreadySaved(contact: AppContact, journal: EvaluationJournal): boolean {
    return contact.evaluationHistory.some(entry => entry.operationId === journal.id);
  }

  private async hold(journal: EvaluationJournal, knownTaskId?: string): Promise<AppContact | null> {
    let latest: AppContact | undefined;
    try {
      latest = await this.api.fetchContact(journal.operation.contactId);
      if (this.alreadySaved(latest, journal)) return this.complete(latest);
      const refreshed = readEvaluationJournal(latest);
      if (refreshed?.id === journal.id) journal = refreshed;
    } catch { /* Leave a conservative pending state; next explicit resume fetches again. */ }
    this.publish({ kind: 'durable-pending', journal, latest, knownTaskId });
    return null;
  }

  hasDeferredContact(id: string): boolean {
    return this.deferred.has(id);
  }

  leavePending(): AppContact | null {
    if (this.state.kind !== 'durable-pending') return null;
    const { journal, knownTaskId, latest } = this.state;
    // Keep this known ID/page-local safety lock, never delete or modify the remote journal.
    this.deferred.set(journal.operation.contactId, { journal, knownTaskId, latest });
    this.publish({ kind: 'idle' });
    return latest ?? null;
  }

  async start(operation: EvaluationOperation): Promise<AppContact | null> {
    if (this.state.kind !== 'idle') return null;
    const previous = this.deferred.get(operation.contactId);
    if (previous) {
      this.publish({ kind: 'durable-pending', ...previous });
      return null;
    }
    this.publish({ kind: 'working', contactName: operation.contactName });
    let fresh: AppContact;
    try {
      fresh = await this.api.fetchContact(operation.contactId);
      buildContactUpdate(fresh.sources, fresh.userDefined, fresh.evaluationHistory);
      const existing = readEvaluationJournal(fresh);
      if (existing) {
        this.publish({ kind: 'durable-pending', journal: existing, latest: fresh });
        return null;
      }
      evaluationDueDate(operation.history.timestamp, operation.months);
      if (!operation.expectedEtag || fresh.etag !== operation.expectedEtag || operation.taskComment.length > 7000) {
        throw new Error('Stale evaluation form or invalid input');
      }
    } catch {
      this.publish({ kind: 'idle', error: 'preflight' });
      return null;
    }

    let journal: EvaluationJournal;
    try { journal = { id: this.makeId(), operation, phase: 'reserved' }; }
    catch { this.publish({ kind: 'idle', error: 'preflight' }); return null; }
    try {
      fresh = await this.write(fresh, journal);
    } catch {
      return this.hold(journal);
    }
    return this.advance(fresh, journal);
  }

  async resumeSavedContact(contactId: string): Promise<AppContact | null> {
    if (this.state.kind !== 'idle') return null;
    this.publish({ kind: 'working', contactName: 'Kontakt' });
    try {
      const fresh = await this.api.fetchContact(contactId);
      const journal = readEvaluationJournal(fresh);
      const previous = this.deferred.get(contactId);
      if (previous) {
        if (this.alreadySaved(fresh, previous.journal)) return this.complete(fresh);
        if (journal?.id === previous.journal.id) {
          this.publish({ kind: 'working', contactName: journal.operation.contactName });
          return await this.advance(fresh, journal, previous.knownTaskId);
        }
        // Only a reserved (never dispatched by this operation) local attempt
        // can be forgotten when the remote journal differs or is absent.
        if (previous.journal.phase !== 'reserved' || previous.knownTaskId) {
          this.publish({ kind: 'durable-pending', ...previous, latest: fresh });
          return null;
        }
        this.deferred.delete(contactId);
      }
      if (!journal) return this.complete(fresh);
      this.publish({ kind: 'working', contactName: journal.operation.contactName });
      return await this.advance(fresh, journal);
    } catch {
      this.publish({ kind: 'idle', error: 'preflight' });
      return null;
    }
  }

  async resumeContact(): Promise<AppContact | null> {
    if (this.state.kind !== 'durable-pending') return null;
    const { journal, knownTaskId } = this.state;
    this.publish({ kind: 'working', contactName: journal.operation.contactName });
    try {
      const fresh = await this.api.fetchContact(journal.operation.contactId);
      if (this.alreadySaved(fresh, journal)) return this.complete(fresh);
      const persisted = readEvaluationJournal(fresh);
      if (persisted?.id !== journal.id) {
        // Do not discard an ambiguous/known task just because the journal was externally changed.
        if (journal.phase !== 'reserved' || knownTaskId) return this.hold(journal, knownTaskId);
        this.deferred.delete(journal.operation.contactId);
        this.publish({ kind: 'idle', error: 'preflight' });
        return null;
      }
      return await this.advance(fresh, persisted, knownTaskId);
    } catch {
      return this.hold(journal, knownTaskId);
    }
  }

  private async advance(contact: AppContact, journal: EvaluationJournal, knownTaskId?: string): Promise<AppContact | null> {
    if (this.alreadySaved(contact, journal)) return this.complete(contact);

    if (journal.phase === 'reserved') {
      // Only a positively acknowledged CAS wins permission to dispatch the single POST.
      const posting: EvaluationJournal = { ...journal, phase: 'posting' };
      try {
        contact = await this.write(contact, posting);
      } catch {
        return this.hold(journal);
      }
      journal = posting;
      try {
        // The remote journal is the safety boundary, not a local fallback response.
        contact = await this.api.fetchContact(posting.operation.contactId);
        const persisted = readEvaluationJournal(contact);
        if (persisted?.id !== posting.id || persisted.phase !== 'posting') return this.hold(posting);
      } catch {
        return this.hold(posting);
      }
      try {
        const op = journal.operation;
        knownTaskId = await this.api.createFollowUpTask(op.contactName, op.contactId, op.taskComment, op.months, journal.id, evaluationDueDate(op.history.timestamp, op.months));
        if (!knownTaskId) throw new Error('Task identifier missing');
      } catch {
        return this.hold(journal);
      }
    }

    if (journal.phase === 'posting' && !knownTaskId) {
      // A posted journal is ambiguous after a reload; a missing marker cannot prove no task exists.
      try {
        const matches = await this.api.findTasksByMarker?.(journal.id);
        if (matches?.length !== 1) return this.hold(journal);
        knownTaskId = matches[0];
      } catch {
        return this.hold(journal);
      }
    }

    if (journal.phase === 'posting' && knownTaskId) {
      const known: EvaluationJournal = { ...journal, phase: 'known', taskId: knownTaskId };
      try {
        contact = await this.write(contact, known);
      } catch {
        return this.hold(journal, knownTaskId);
      }
      journal = known;
    }

    if (journal.phase !== 'known') return this.hold(journal, knownTaskId);
    const history: EvaluationHistory[] = [
      { ...journal.operation.history, taskId: journal.taskId, operationId: journal.id },
      ...contact.evaluationHistory,
    ].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
    try {
      return this.complete(await this.write(contact, null, history));
    } catch {
      return this.hold(journal, journal.taskId);
    }
  }
}
