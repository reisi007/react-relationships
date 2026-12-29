import { marker } from './evaluationJournal.ts';
import { buildContactUpdate, HISTORY_KEY, type ContactSource, type UserDefined } from './contactUpdate.ts';

export interface EvaluationHistory {
  timestamp: string;
  score: number;
  tier: number;
  sphere: 'PRIVAT' | 'BUSINESS';
  comment: string;
  taskId?: string;
  operationId?: string;
}

export interface AppContact {
  id: string; // resourceName (e.g., people/c12345)
  etag: string;
  sources: ContactSource[];
  userDefined: UserDefined[];
  firstName: string;
  lastName: string;
  email: string;
  evaluationHistory: EvaluationHistory[];
}

interface GooglePerson {
  resourceName: string;
  etag: string;
  names?: { givenName?: string; familyName?: string; displayName?: string }[];
  emailAddresses?: { value?: string }[];
  metadata?: { sources?: ContactSource[] };
  userDefined?: UserDefined[];
}

function toContact(person: GooglePerson, strictHistory = false): AppContact {
  const names = person.names?.[0] || {};
  const emails = person.emailAddresses?.[0] || {};
  const userDefined = person.userDefined ?? [];
  const historyField = userDefined.find(field => field.key === HISTORY_KEY);
  let evaluationHistory: EvaluationHistory[] = [];

  if (historyField) {
    try {
      const parsed: unknown = JSON.parse(historyField.value);
      if (!Array.isArray(parsed) || !parsed.every(entry =>
        entry && typeof entry === 'object' && typeof entry.timestamp === 'string' &&
        typeof entry.score === 'number' && typeof entry.tier === 'number' &&
        (entry.sphere === 'PRIVAT' || entry.sphere === 'BUSINESS') &&
        typeof entry.comment === 'string' &&
        (entry.taskId === undefined || typeof entry.taskId === 'string') &&
        (entry.operationId === undefined || typeof entry.operationId === 'string'))) {
        throw new Error('Invalid evaluation history');
      }
      evaluationHistory = parsed;
    } catch (error) {
      if (strictHistory) throw error;
      console.warn('Could not parse evaluation history', error);
    }
  }

  return {
    id: person.resourceName,
    etag: person.etag,
    sources: person.metadata?.sources ?? [],
    userDefined,
    firstName: names.givenName || '',
    lastName: names.familyName || '',
    email: emails.value || 'Keine E-Mail',
    evaluationHistory: evaluationHistory.sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    ),
  };
}

export const googleApi = {
  async fetchContacts(token: string, assertSession: () => void = () => {}): Promise<AppContact[]> {
    const contacts: AppContact[] = [];
    let pageToken: string | undefined;
    const seen = new Set<string>();
    do {
      const url = new URL('https://people.googleapis.com/v1/people/me/connections?personFields=metadata,names,emailAddresses,userDefined&pageSize=1000');
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      assertSession();
      const response = await fetch(url.toString(), { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error('Failed to fetch contacts from Google People API');
      const data: { connections?: GooglePerson[]; nextPageToken?: string } = await response.json();
      contacts.push(...(data.connections ?? []).map(person => toContact(person)));
      pageToken = data.nextPageToken;
      if (pageToken && seen.has(pageToken)) throw new Error('Invalid contacts pagination');
      if (pageToken) seen.add(pageToken);
    } while (pageToken);
    return contacts;
  },

  async fetchContact(resourceName: string, token: string): Promise<AppContact> {
    const response = await fetch(
      `https://people.googleapis.com/v1/${resourceName}?personFields=metadata,names,emailAddresses,userDefined`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!response.ok) throw new Error('Failed to reload contact');
    const data: GooglePerson = await response.json();
    if (data.resourceName !== resourceName) throw new Error('Contact identity changed');
    return toContact(data, true);
  },

  async updateContactHistory(contact: AppContact, history: EvaluationHistory[], token: string, journal?: string | null): Promise<Pick<AppContact, 'etag' | 'sources' | 'userDefined'>> {

    const updateBody = buildContactUpdate(contact.sources, contact.userDefined, history, journal);

    const response = await fetch(
      `https://people.googleapis.com/v1/${contact.id}:updateContact?updatePersonFields=userDefined&personFields=metadata,userDefined`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(updateBody),
      }
    );

    if (!response.ok) {
      const err = await response.json();
      console.error('Update failed:', err);
      throw new Error('Failed to update contact history');
    }

    const data: GooglePerson = await response.json();
    return {
      etag: data.etag,
      sources: data.metadata?.sources ?? [],
      userDefined: data.userDefined ?? updateBody.userDefined,
    };
  },

  async findTasksByMarker(operationId: string, token: string, assertSession: () => void = () => {}): Promise<string[]> {
    const matches: string[] = [];
    const needle = marker(operationId);
    const readPages = async <T>(baseUrl: string, visit: (item: T) => Promise<void>): Promise<void> => {
      let pageToken: string | undefined;
      const seen = new Set<string>();
      do {
        const url = new URL(baseUrl);
        if (pageToken) url.searchParams.set('pageToken', pageToken);
        assertSession();
        const response = await fetch(url.toString(), { headers: { Authorization: `Bearer ${token}` } });
        if (!response.ok) throw new Error('Failed to reconcile tasks');
        const page: { items?: T[]; nextPageToken?: string } = await response.json();
        for (const item of page.items ?? []) await visit(item);
        pageToken = page.nextPageToken;
        if (pageToken && seen.has(pageToken)) throw new Error('Invalid task pagination');
        if (pageToken) seen.add(pageToken);
      } while (pageToken);
    };
    await readPages<{ id: string }>('https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=100', async list => {
      await readPages<{ id: string; notes?: string }>(
        `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(list.id)}/tasks?maxResults=100&showCompleted=true&showHidden=true`,
        async task => { if (task.notes?.split('\n').includes(needle)) matches.push(task.id); },
      );
    });
    return matches;
  },

  async createFollowUpTask(contactName: string, contactId: string, comment: string, months: number, token: string, operationId?: string, dueAt?: string): Promise<string> {

    const dueDate = dueAt ? new Date(dueAt) : new Date();
    if (!dueAt) dueDate.setMonth(dueDate.getMonth() + months);
    if (!Number.isFinite(dueDate.getTime())) throw new Error('Invalid task due date');

    const appUrl = `https://contacts.reisinger.pictures/contacts?id=${encodeURIComponent(contactId)}`;
    
    const taskBody = {
      title: `[Netzwerk-Re-Evaluierung] - ${contactName}`,
      notes: `Letzte Evaluierung: ${comment}\n\nLink zum Kontakt: ${appUrl}${operationId ? '\n' + marker(operationId) : ''}`,
      due: dueDate.toISOString(),
    };

    const response = await fetch('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(taskBody),
    });

    if (!response.ok) {
      throw new Error('Failed to create Google Task');
    }

    const data: { id?: unknown } = await response.json();
    if (typeof data.id !== 'string' || !data.id) throw new Error('Missing task identifier');
    return data.id;
  }
}