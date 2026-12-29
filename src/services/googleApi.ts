import { googleAuth } from './googleAuth';

import { buildContactUpdate, HISTORY_KEY, type ContactSource, type UserDefined } from './contactUpdate';

export interface EvaluationHistory {
  timestamp: string;
  score: number;
  tier: number;
  sphere: 'PRIVAT' | 'BUSINESS';
  comment: string;
  taskId?: string;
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
        (entry.taskId === undefined || typeof entry.taskId === 'string'))) {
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
  async fetchContacts(): Promise<AppContact[]> {
    const token = googleAuth.getToken();
    if (!token) throw new Error('Not authenticated');

    // Fetch up to 1000 contacts for the MVP
    const response = await fetch(
      'https://people.googleapis.com/v1/people/me/connections?personFields=metadata,names,emailAddresses,userDefined&pageSize=1000',
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );

    if (!response.ok) {
      throw new Error('Failed to fetch contacts from Google People API');
    }

    const data = await response.json();
    const connections = data.connections || [];

    return connections.map((person: GooglePerson) => toContact(person));
  },

  async fetchContact(resourceName: string): Promise<AppContact> {
    const token = googleAuth.getToken();
    if (!token) throw new Error('Not authenticated');
    const response = await fetch(
      `https://people.googleapis.com/v1/${resourceName}?personFields=metadata,names,emailAddresses,userDefined`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!response.ok) throw new Error('Failed to reload contact');
    const data: GooglePerson = await response.json();
    if (data.resourceName !== resourceName) throw new Error('Contact identity changed');
    return toContact(data, true);
  },

  async updateContactHistory(contact: AppContact, history: EvaluationHistory[]): Promise<Pick<AppContact, 'etag' | 'sources' | 'userDefined'>> {
    const token = googleAuth.getToken();
    if (!token) throw new Error('Not authenticated');

    const updateBody = buildContactUpdate(contact.sources, contact.userDefined, history);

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

  async createFollowUpTask(contactName: string, contactId: string, comment: string, months: number): Promise<string> {
    const token = googleAuth.getToken();
    if (!token) throw new Error('Not authenticated');

    const dueDate = new Date();
    dueDate.setMonth(dueDate.getMonth() + months);

    const appUrl = `https://contacts.reisinger.pictures/contacts?id=${encodeURIComponent(contactId)}`;
    
    const taskBody = {
      title: `[Netzwerk-Re-Evaluierung] - ${contactName}`,
      notes: `Letzte Evaluierung: ${comment}\n\nLink zum Kontakt: ${appUrl}`,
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