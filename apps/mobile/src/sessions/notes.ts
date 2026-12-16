/**
 * Markdown workspace notes: context records of kind `note`, listed, read and saved.
 *
 * Pure TypeScript: no React Native imports.
 */
import type { ContextScope } from "@agentrail/contracts";
import type { FactoryClient } from "@agentrail/sdk";
import type { HostedSessionApi } from "./hosted.ts";

export type NoteSummary = { id: string; title: string };

export type NoteDraft = {
  /** Absent for a note that hasn't been saved. */
  id?: string;
  digest?: string;
  scope: ContextScope;
  tags?: string[];
  title: string;
  body: string;
};

export type NotesState = {
  busy: boolean;
  notes: NoteSummary[];
  editing?: NoteDraft;
  dirty: boolean;
  error?: string;
};

export function createNotesController(options: {
  client: Pick<FactoryClient, "listContext" | "getContext" | "recordContext">;
  hosted: Pick<HostedSessionApi, "reviseNote">;
}) {
  const { client, hosted } = options;
  const listeners = new Set<() => void>();
  let state: NotesState = { busy: false, notes: [], dirty: false };

  function publish(patch: Partial<NotesState>) {
    const { error: _cleared, ...rest } = state;
    state = { ...rest, ...patch };
    for (const listener of listeners) listener();
  }

  const unavailable = (status: number | undefined, message: string) =>
    status === 404 ? "This server doesn’t offer workspace notes." : message;

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    async list() {
      publish({ busy: true });
      const result = await client.listContext();
      if (!result.ok) {
        return publish({
          busy: false,
          error: unavailable(result.error.status, result.error.message),
        });
      }
      publish({
        busy: false,
        notes: result.value.hits
          .filter(
            (hit) =>
              hit.kind === "note" && hit.status === "active" && hit.supersededBy.length === 0,
          )
          .map(({ id, title }) => ({ id, title })),
      });
    },

    async open(id: string) {
      publish({ busy: true });
      const result = await client.getContext(id);
      if (!result.ok) {
        return publish({
          busy: false,
          error: unavailable(result.error.status, result.error.message),
        });
      }
      const { record } = result.value;
      publish({
        busy: false,
        dirty: false,
        editing: {
          id: record.id,
          digest: record.digest,
          scope: record.content.scope,
          ...(record.content.tags ? { tags: record.content.tags } : {}),
          title: record.content.title,
          body: record.content.body,
        },
      });
    },

    create() {
      publish({ dirty: false, editing: { scope: { level: "team" }, title: "", body: "" } });
    },

    edit(patch: Partial<Pick<NoteDraft, "title" | "body">>) {
      if (state.editing) publish({ dirty: true, editing: { ...state.editing, ...patch } });
    },

    close() {
      const { editing: _closed, error: _cleared, ...rest } = state;
      state = { ...rest, dirty: false };
      for (const listener of listeners) listener();
    },

    /** The draft stays until the server has it. */
    async save(): Promise<boolean> {
      const draft = state.editing;
      if (!draft || state.busy) return false;
      const title = draft.title.trim();
      if (!title) {
        publish({ error: "Give the note a title." });
        return false;
      }
      publish({ busy: true });
      const content = {
        scope: draft.scope,
        ...(draft.tags ? { tags: draft.tags } : {}),
        title,
        body: draft.body,
      };
      let written: { recordId: string; digest: string };
      if (draft.id && draft.digest) {
        const result = await hosted.reviseNote(draft.id, draft.digest, content);
        if (!result.ok) {
          publish({
            busy: false,
            error:
              result.status === 409
                ? "This note changed somewhere else. Reopen it before saving."
                : unavailable(result.status, result.error),
          });
          return false;
        }
        written = result.value;
      } else {
        const result = await client.recordContext({ kind: "note", content });
        if (!result.ok) {
          publish({ busy: false, error: unavailable(result.error.status, result.error.message) });
          return false;
        }
        written = result.value;
      }
      const current = state.editing;
      publish({
        busy: false,
        // Keep what was typed while saving.
        dirty: current !== draft,
        ...(current
          ? { editing: { ...current, id: written.recordId, digest: written.digest } }
          : {}),
        notes: [
          { id: written.recordId, title },
          ...state.notes.filter((note) => note.id !== written.recordId),
        ],
      });
      return true;
    },
  };
}

export type NotesController = ReturnType<typeof createNotesController>;
