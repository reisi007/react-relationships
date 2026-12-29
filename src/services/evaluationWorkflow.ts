import type { AppContact, EvaluationHistory } from './googleApi';
import { buildContactUpdate } from './contactUpdate.ts';

export interface EvaluationOperation {
  contactId: string;
  contactName: string;
  history: EvaluationHistory;
  taskComment: string;
  months: number;
  expectedEtag?: string;
}

export interface WorkflowApi {
  fetchContact(id: string): Promise<AppContact>;
  createFollowUpTask(name: string, id: string, comment: string, months: number, operationId?: string, dueAt?: string): Promise<string>;
  updateContactHistory(contact: AppContact, history: EvaluationHistory[], journal?: string | null): Promise<Pick<AppContact, 'etag' | 'sources' | 'userDefined'>>;
  findTasksByMarker?(operationId: string): Promise<string[]>;
}

interface PendingOperation {
  operation: EvaluationOperation;
  taskId: string;
}

export class EvaluationSessionChanged extends Error {}

export type EvaluationState =
  | { kind: 'idle'; error?: 'preflight' }
  | { kind: 'working'; contactName: string }
  | { kind: 'retry-contact'; pending: PendingOperation; latest?: AppContact }
  | { kind: 'uncertain-task'; contactName: string }
  | { kind: 'durable-pending'; journal: import('./evaluationJournal').EvaluationJournal; latest?: AppContact; knownTaskId?: string };

/** Page-lifetime coordinator; known Tasks IDs survive contact failures and SPA navigation. */
export class EvaluationWorkflow {
  private state: EvaluationState = { kind: 'idle' };
  private readonly listeners = new Set<() => void>();

  private readonly api: WorkflowApi;

  constructor(api: WorkflowApi) {
    this.api = api;
  }

  getSnapshot = (): EvaluationState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private setState(state: EvaluationState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  private complete(contact: AppContact): AppContact {
    this.setState({ kind: 'idle' });
    return contact;
  }

  async start(operation: EvaluationOperation): Promise<AppContact | null> {
    if (this.state.kind !== 'idle') return null;
    this.setState({ kind: 'working', contactName: operation.contactName });

    let fresh: AppContact;
    try {
      fresh = await this.api.fetchContact(operation.contactId);
      // Do not create a task if a source etag or valid history is already missing.
      buildContactUpdate(fresh.sources, fresh.userDefined, fresh.evaluationHistory);
    } catch {
      this.setState({ kind: 'idle', error: 'preflight' });
      return null;
    }

    let taskId: string;
    try {
      taskId = await this.api.createFollowUpTask(operation.contactName, operation.contactId, operation.taskComment, operation.months);
      if (!taskId) throw new Error('Missing task ID');
    } catch (error) {
      // A known session mismatch was rejected before dispatch: no POST happened.
      if (error instanceof EvaluationSessionChanged) {
        this.setState({ kind: 'idle', error: 'preflight' });
      } else {
        // A transport failure may conceal a successful POST. Never replay it automatically.
        this.setState({ kind: 'uncertain-task', contactName: operation.contactName });
      }
      return null;
    }
    return this.saveContact({ operation, taskId }, fresh);
  }

  async resumeContact(): Promise<AppContact | null> {
    if (this.state.kind !== 'retry-contact') return null;
    const pending = this.state.pending;
    this.setState({ kind: 'working', contactName: pending.operation.contactName });
    try {
      return await this.saveContact(pending, await this.api.fetchContact(pending.operation.contactId));
    } catch {
      this.setState({ kind: 'retry-contact', pending });
      return null;
    }
  }

  private async saveContact(pending: PendingOperation, fresh: AppContact): Promise<AppContact | null> {
    const { taskId, operation } = pending;
    if (fresh.evaluationHistory.some(entry => entry.taskId === taskId)) {
      return this.complete(fresh);
    }
    const updatedHistory = [{ ...operation.history, taskId }, ...fresh.evaluationHistory].sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );
    try {
      const metadata = await this.api.updateContactHistory(fresh, updatedHistory);
      return this.complete({ ...fresh, ...metadata, evaluationHistory: updatedHistory });
    } catch {
      // Refetch after an etag conflict or ambiguous response. No hidden PATCH retry.
      // If the original update succeeded but the response was lost, recognise its task ID.
      let latest: AppContact | undefined;
      try {
        latest = await this.api.fetchContact(operation.contactId);
        if (latest.evaluationHistory.some(entry => entry.taskId === taskId)) {
          return this.complete(latest);
        }
      } catch {
        // Keep the known task ID even if the refetch fails; explicit retry can refetch later.
      }
      this.setState({ kind: 'retry-contact', pending, latest });
      return null;
    }
  }
}
