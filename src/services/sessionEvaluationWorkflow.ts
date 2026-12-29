import { EvaluationSessionChanged, EvaluationWorkflow } from './evaluationWorkflow.ts';
import type { EvaluationOperation, EvaluationState, WorkflowApi } from './evaluationWorkflow.ts';
import type { AppContact } from './googleApi';

type SessionView = EvaluationState | { kind: 'blocked-session' };
const idle: SessionView = Object.freeze({ kind: 'idle' });
const blocked: SessionView = Object.freeze({ kind: 'blocked-session' });

/** An operation belongs to the exact authenticated session which created it. */
export class SessionEvaluationWorkflow {
  private bound: { session: string; workflow: EvaluationWorkflow; disconnect: () => void } | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly getSession: () => string | null;
  private readonly subscribeSession: (callback: () => void) => () => void;
  private readonly apiForSession: (session: string) => WorkflowApi;

  constructor(getSession: () => string | null, subscribeSession: (callback: () => void) => () => void, apiForSession: (session: string) => WorkflowApi) {
    this.getSession = getSession;
    this.subscribeSession = subscribeSession;
    this.apiForSession = apiForSession;
  }

  private notify = (): void => {
    for (const listener of this.listeners) listener();
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    const disconnectSession = this.subscribeSession(listener);
    return () => {
      this.listeners.delete(listener);
      disconnectSession();
    };
  };

  getSnapshot = (): SessionView => {
    if (!this.bound) return idle;
    const state = this.bound.workflow.getSnapshot();
    if (this.getSession() !== this.bound.session) return state.kind === 'idle' ? idle : blocked;
    return state;
  };

  private bind(session: string): EvaluationWorkflow {
    this.bound?.disconnect();
    const api = this.apiForSession(session);
    const check = () => {
      if (this.getSession() !== session) throw new EvaluationSessionChanged('Original authentication session is no longer active');
    };
    const workflow = new EvaluationWorkflow({
      fetchContact: async id => { check(); return api.fetchContact(id); },
      createFollowUpTask: async (name, id, comment, months) => { check(); return api.createFollowUpTask(name, id, comment, months); },
      updateContactHistory: async (contact, history) => { check(); return api.updateContactHistory(contact, history); },
    });
    this.bound = { session, workflow, disconnect: workflow.subscribe(this.notify) };
    return workflow;
  }

  async start(operation: EvaluationOperation, expectedSession: string | null): Promise<AppContact | null> {
    const session = this.getSession();
    if (!session || session !== expectedSession) return null;
    if (this.bound && this.bound.workflow.getSnapshot().kind !== 'idle') return null;
    const workflow = this.bound?.session === session ? this.bound.workflow : this.bind(session);
    const result = await workflow.start(operation);
    // An in-flight response from the old session must not enter the new session's UI.
    return this.getSession() === session ? result : null;
  }

  async resumeContact(expectedSession: string | null): Promise<AppContact | null> {
    const bound = this.bound;
    if (!bound || bound.session !== expectedSession || this.getSession() !== bound.session) return null;
    const result = await bound.workflow.resumeContact();
    return this.getSession() === bound.session ? result : null;
  }
}
