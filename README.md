# 🕸️ Network Tracker

Network Tracker ist eine React-basierte Anwendung, die entwickelt wurde, um dein privates und berufliches Netzwerk systematisch zu analysieren, zu bewerten und zu pflegen. Sie integriert sich direkt in Google Contacts und Google Tasks, um echte Kontakte zu synchronisieren und intelligente Follow-up-Erinnerungen einzurichten.

## 🌟 Features
* **Google Integration**: Sichere Authentifizierung über den Google OAuth 2.0 Flow.
* **Kontakt-Synchronisation**: Lese und synchronisiere Kontakte über die Google People API.
* **Evaluierungs-Workflow**: Bewerte Kontakte im Bereich "Privat" oder "Business" mit interaktiven Slidern.
* **Dashboard Pyramiden**: Visualisiere die Verteilung deines Netzwerks über 4 Stufen basierend auf den Evaluierungs-Scores.
* **Smarte Erinnerungen**: Erstelle automatisch Follow-up-Tasks in Google Tasks (in 3, 6 oder 12 Monaten).

## 🛠️ Tech Stack
* **Frontend**: React (v19), TypeScript, Vite
* **Styling**: Tailwind CSS (v4), daisyUI (v5)
* **Routing**: React Router (v7)
* **Forms**: react-hook-form, zod

## 🚀 Getting Started
1. Abhängigkeiten installieren: `npm install`
2. Lege eine `.env` Datei mit deiner Google Client ID an: `VITE_GOOGLE_CLIENT_ID=deine_client_id_hier`
3. Starte den Development Server: `npm run "⚡ dev"`


## Google OAuth

The browser-only app uses the official [Google Identity Services token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model) in popup mode. Configure the OAuth web client with the app's authorized JavaScript origin (including localhost for local development). The Google Contacts and Tasks scopes are required. No client secret belongs in the SPA. If hosted with CSP/COOP headers, follow Google's [GIS setup requirements](https://developers.google.com/identity/oauth2/web/guides/get-google-api-clientid), including popup-compatible COOP. Access tokens live only in page memory; after refresh/expiry the user explicitly authorizes again. Previous redirect fragments or stored credentials are never accepted as login responses.


## Evaluation recovery and consistency

Each evaluation reserves a durable, per-contact journal in a dedicated Google Contacts custom field through the [People API source-etag update contract](https://developers.google.com/people/api/rest/v1/people/updateContact). Separately authenticated clients see only their own Google account's records. An acknowledged optimistic-concurrency transition from reserved to posting is required before issuing a Tasks insert. On recovery, a posting operation can only be reconciled by locating its unique marker in Google Tasks (including other accessible lists, completed and hidden tasks), not by issuing another insert. A known task ID is recorded before finalizing history and clearing the journal in a contact update. A saved operation ID prevents repeated finalization. A missing or ambiguous marker remains held: the [Tasks insert API](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks/insert) does not document an idempotency key and an absent result is not proof that no task was created. Resolve by reviewing Tasks and rechecking; no automatic replay is offered. External deletion/modification of the journal or marker, stale app versions, and providers that do not honor their documented CAS semantics cannot be made exactly-once by a browser client. Deploy only the updated client and retain the operation notes until completion.

A held ambiguous operation can be left pending without changing the durable contact journal or replaying a task. Only that contact remains blocked for a new evaluation; other contacts remain usable. The pending button resumes the existing journal. A known task ID that has not yet been persisted is retained in the current session's per-contact deferred view, with marker recovery after reload. Reminder due dates use the original evaluation timestamp's UTC calendar day plus the selected months (clamped to the last day of a short month); delayed recovery never moves the reminder forward by the delay.
