export interface ContactSource { type: string; id: string; etag?: string }
export interface UserDefined { key: string; value: string }
export const HISTORY_KEY = 'network_tracker_history';

// The People API replaces the whole userDefined field and checks each contact source's etag.
export function buildContactUpdate(sources: readonly ContactSource[], fields: readonly UserDefined[], history: readonly unknown[]) {
  const contactSources = sources.filter(source => source.type === 'CONTACT');
  if (!contactSources.length || contactSources.some(source => !source.etag)) {
    throw new Error('Missing contact source metadata; reload the contact before updating');
  }
  return {
    metadata: { sources: contactSources },
    userDefined: [
      ...fields.filter(field => field.key !== HISTORY_KEY).map(({ key, value }) => ({ key, value })),
      { key: HISTORY_KEY, value: JSON.stringify(history) },
    ],
  };
}
