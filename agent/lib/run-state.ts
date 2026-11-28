import { defineState } from "eve/context";
import type { Run } from "./types.ts";

/**
 * Runs made against a user's own endpoint cannot be recomputed from their reference, so
 * they are kept in the session's durable state together with the analysis of each trace the
 * endpoint returned. That survives restarts and serverless hosts, where process memory does not.
 */
interface Stored {
  run: Run;
  /** The analysis of each row's trace, or null where the endpoint returned none. */
  traces: (unknown | null)[];
}

// A baseline, a head and the skill's four reruns, with room to spare.
const KEEP = 8;
const state = defineState<Record<string, Stored>>("rag-doctor.runs", () => ({}));
const memory = new Map<string, Stored>();

/** State needs a live eve session. Outside one (unit tests) fall back to process memory. */
function read(): Record<string, Stored> {
  try {
    return state.get();
  } catch {
    return Object.fromEntries(memory);
  }
}

/** Returns where the run was kept: the session's durable state, or only this process. */
export function storeRun(run: Run, traces: (unknown | null)[]): "session" | "process" {
  const entry: Stored = { run, traces };
  memory.set(run.run_id, entry);
  try {
    state.update((current) => {
      const next = { ...current, [run.run_id]: entry };
      // Oldest first: keep the session's state bounded.
      for (const id of Object.keys(next).slice(0, Math.max(0, Object.keys(next).length - KEEP))) delete next[id];
      return next;
    });
    return "session";
  } catch {
    return "process";
  }
}

export const storedRun = (id: string): Run | null => (read()[id] ?? memory.get(id))?.run ?? null;
export const storedTrace = (id: string, index: number): unknown | null => (read()[id] ?? memory.get(id))?.traces[index] ?? null;
