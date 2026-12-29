import type { AppContact } from './googleApi';
import type { EvaluationOperation } from './evaluationWorkflow';

import { JOURNAL_KEY } from './contactUpdate.ts';

export type EvaluationJournal = {
  id: string;
  operation: EvaluationOperation;
} & (
  | { phase: 'reserved' | 'posting' }
  | { phase: 'known'; taskId: string }
);

export function hasEvaluationJournal(contact: AppContact): boolean {
  return contact.userDefined.some(field => field.key === JOURNAL_KEY);
}

export function marker(id: string): string {
  return '[network-tracker-evaluation:' + id + ']';
}

export function readEvaluationJournal(contact: AppContact): EvaluationJournal | null {
  const values = contact.userDefined.filter(field => field.key === JOURNAL_KEY);
  if (!values.length) return null;
  if (values.length !== 1) throw new Error('Ambiguous evaluation journal');
  const raw: unknown = JSON.parse(values[0].value);
  if (!raw || typeof raw !== 'object') throw new Error('Invalid evaluation journal');
  const journal = raw as Partial<EvaluationJournal>;
  const operation = journal.operation;
  const history = operation?.history;
  if (typeof journal.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(journal.id) ||
      !operation || operation.contactId !== contact.id || typeof operation.contactName !== 'string' ||
      typeof operation.taskComment !== 'string' || ![3, 6, 12].includes(operation.months) ||
      !history || typeof history.timestamp !== 'string' || !Number.isFinite(Date.parse(history.timestamp)) ||
      typeof history.score !== 'number' || typeof history.tier !== 'number' ||
      (history.sphere !== 'PRIVAT' && history.sphere !== 'BUSINESS') || typeof history.comment !== 'string' ||
      (journal.phase !== 'reserved' && journal.phase !== 'posting' && journal.phase !== 'known') ||
      (journal.phase === 'known' && (typeof journal.taskId !== 'string' || !journal.taskId))) {
    throw new Error('Invalid evaluation journal');
  }
  return journal as EvaluationJournal;
}
