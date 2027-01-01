import type { Coord, Collection, Pin } from "./types.js";
import { coordinate, requireUI } from "./coordinates.js";

export type Note = {
  id: string;
  at: Coord;
  author: string;
  text: string;
  resolved?: boolean;
};
export type NoteChange = {
  id: string;
  actor: string;
  version: number;
  note: Note | null;
};
function validString(x: string, max: number) {
  return typeof x === "string" && x.trim().length > 0 && x.length <= max;
}
const maxRemoteVersion = 2 ** 48 - 1;
function validate(op: NoteChange, local: boolean) {
  requireUI(
    validString(op.id, 128) &&
      validString(op.actor, 128) &&
      Number.isSafeInteger(op.version) &&
      op.version > 0 &&
      op.version <= (local ? Number.MAX_SAFE_INTEGER : maxRemoteVersion),
    "BAD_CHANGE",
  );
  if (op.note !== null) {
    const n = op.note;
    requireUI(
      n?.id === op.id &&
        validString(n.author, 64) &&
        validString(n.text, 500) &&
        (n.resolved === undefined || typeof n.resolved === "boolean"),
      "BAD_NOTE",
    );
    coordinate(n.at);
  }
}
// Transport-independent replicated notes. Each actor must have a unique ID.
// Keep deletion records so an old snapshot cannot resurrect a removed item.
export class SharedNotes {
  private clock = 0;
  private records = new Map<string, NoteChange>();
  constructor(
    readonly actor: string,
    private collection: Collection,
  ) {
    requireUI(validString(actor, 128), "BAD_ACTOR");
  }
  snapshot() {
    return structuredClone([...this.records.values()]);
  }
  get(id: string) {
    return structuredClone(this.records.get(id)?.note ?? undefined);
  }
  put(note: Note) {
    return this.local(note.id, note);
  }
  remove(id: string) {
    return this.local(id, null);
  }
  private local(id: string, note: Note | null) {
    const change = { id, actor: this.actor, version: this.clock + 1, note };
    this.apply([change], true);
    return structuredClone(change);
  }
  merge(changes: readonly NoteChange[]) {
    return this.apply(changes, false);
  }
  private apply(changes: readonly NoteChange[], local: boolean) {
    const staged = new Map<string, NoteChange>();
    let clock = this.clock;
    for (const change of changes) {
      validate(change, local);
      const { version, id, actor } = change,
        prev = staged.get(id) ?? this.records.get(id);
      clock = Math.max(clock, version);
      if (
        !prev ||
        prev.version < version ||
        (prev.version === version && prev.actor < actor)
      )
        staged.set(id, structuredClone(change));
    }
    if (!staged.size) return 0;
    const put: Pin[] = [],
      remove: string[] = [];
    for (const { id, note } of staged.values()) {
      if (!note) remove.push(id);
      else
        put.push({
          kind: "pin",
          id,
          at: note.at,
          label: (note.resolved ? "済 " : "") + note.text,
          icon: note.resolved ? "✓" : "✎",
          draggable: true,
        });
    }
    this.collection.commit({ put, remove });
    this.clock = clock;
    for (const [id, change] of staged) this.records.set(id, change);
    return staged.size;
  }
}
