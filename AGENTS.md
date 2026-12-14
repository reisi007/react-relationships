# AGENTS.md — Network Tracker

## 1. Language policy

- **Technical content** (docs, code, variable names, schemas, comments): **English**.
- **User interface** (all user-facing strings — menus, dialogs, labels, content): **German**.

## 2. AI interaction & workflow

- **Full code output:** provide the complete copy-pasteable code for any modified file; avoid partial snippets or diffs.
- **Proactive rule suggestion:** suggest new rules when identifying recurring patterns or risks of critical mistakes.

## 3. Frontend

- **Styling:** Tailwind CSS v4 + daisyUI v5 only; no custom CSS in style blocks or separate files unless unavoidable.
- **Stack:** React + TypeScript via Vite; client-side routing strictly via React Router.
- **Forms:** `react-hook-form` + `@hookform/resolvers` + `zod` for schema validation.
- **Type safety:** no `as any` (or similar assertions) for form mappings/response updates — use structural types, typed handlers (e.g. `SubmitHandler<T>`), or explicit assignments matching the data-interface layer.
- **Async effects / mount safety:** `useEffect` bodies that mutate state immediately should run in an async-safe container or be deferred (structural flag / macro-task `setTimeout`) to prevent cascading layout paint cycles.

## 4. Google integrations (`src/services/googleApi.ts`)

- **People API:** when updating a contact, preserve all existing `userDefined` fields while adding/updating the JSON evaluation history. Current `updateContactHistory` (`src/services/googleApi.ts`) sends only the history field, so this is a requirement—not a description of current behavior.
- **Tasks API:** follow-up tasks at 3/6/12-month intervals (see `src/data/schemas.ts`) need contextual notes and an actionable contact link using `/contacts?id=<encoded-id>`. `ContactList.tsx` currently ignores `?id`; do not assume the link opens/selects that contact until query handling is implemented.

## Scripts and gates

- `pnpm dev`, `pnpm preview`, `pnpm lint` / `pnpm lint:fix`; `pnpm build` runs `tsc -b` before Vite (no standalone typecheck). Use `pnpm run pack` for Repomix.
- Put directory-specific rules in the local `AGENTS.md`, loaded on file read.
- Start `docs/plans/` plans with `**Status:** Plan | In Arbeit | Done | Empfehlung, nicht implementiert`.
- Run `ratchet check` (preset `agent-rules`) before every commit and in CI.
