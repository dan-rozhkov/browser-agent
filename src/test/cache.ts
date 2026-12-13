// The per-step cache of `@sideform/browser-agent/test`
// (docs/specs/2026-12-13-agent-test-steps-design.md, "Cache"). Node only.
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { QaCheck } from "../shared/qaTypes.js";
import type { BrowseTraceReproAction, ReproLocator } from "../shared/trace.js";

/** `format` of a cache file. */
export const AGENT_STEP_CACHE_FORMAT = "sideform.agent-steps";
/** `version` of a cache file. */
export const AGENT_STEP_CACHE_VERSION = 1;

/** One deterministic check of a cached `assert` step. `locator` is the element an `index` check named in the live run. */
export interface CachedCheck {
  check: QaCheck;
  locator?: ReproLocator;
}

/** A cached step. `act`: the Playwright actions the live run took. `assert`: the checks the live run passed. */
export type StepCacheEntry =
  | { kind: "act"; instruction: string; actions: BrowseTraceReproAction[] }
  | { kind: "assert"; instruction: string; checks: CachedCheck[] };

/** Where verified steps live. `fileStepCache(dir)` is the committed-file implementation. */
export interface StepCache {
  get(scope: string, key: string): Promise<StepCacheEntry | undefined>;
  set(scope: string, key: string, entry: StepCacheEntry): Promise<void>;
  delete(scope: string, key: string): Promise<void>;
  /** Writes what changed since the last flush. The tester calls it after every change. */
  flush(): Promise<void>;
}

/** The JSON of one cache file (one per scope). */
export interface StepCacheFile {
  format: typeof AGENT_STEP_CACHE_FORMAT;
  version: typeof AGENT_STEP_CACHE_VERSION;
  scope: string;
  /** Key: `<sha256 of kind, template and params>#<ordinal>`. Sorted on write. */
  steps: Record<string, StepCacheEntry>;
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** JSON with object keys sorted, so the same params give the same key in any order. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** The hash part of a step key: sha256 of the kind, the instruction template and the params. */
export function stepHash(kind: string, template: string, params?: Record<string, string | number>): string {
  return sha256(stableJson([kind, template, params ?? {}]));
}

/** The file name of a scope: a readable slug and a hash of the full scope (two scopes never share a file). */
export function scopeFileName(scope: string): string {
  const slug = scope.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/, "");
  return `${slug || "scope"}-${sha256(scope).slice(0, 10)}.json`;
}

function isEntry(v: unknown): v is StepCacheEntry {
  if (!v || typeof v !== "object") return false;
  const e = v as Record<string, unknown>;
  if (typeof e.instruction !== "string") return false;
  if (e.kind === "act") return Array.isArray(e.actions);
  if (e.kind === "assert") return Array.isArray(e.checks);
  return false;
}

/**
 * A cache of one JSON file per scope in `dir` (see `StepCacheFile`). A file is read on the first `get` of its scope;
 * a missing, unreadable or foreign file counts as empty and is replaced on the next write. `flush` writes the changed
 * scopes only (temp file with a random name + rename), with sorted keys, so an unchanged cache gives no diff. Before it
 * writes a scope, `flush` reads the file again and applies only this cache's own changes (sets and deletes) to it, so
 * two processes that record steps of the same scope one after the other keep each other's entries. (Two flushes at the
 * very same moment can still race: the last rename wins.)
 */
export function fileStepCache(dir: string): StepCache {
  const scopes = new Map<string, Promise<Map<string, StepCacheEntry>>>();
  /** Per scope: the changes since the last flush (`null` = deleted). */
  const pending = new Map<string, Map<string, StepCacheEntry | null>>();
  const read = async (scope: string): Promise<Map<string, StepCacheEntry>> => {
    const map = new Map<string, StepCacheEntry>();
    try {
      const raw = JSON.parse(await readFile(join(dir, scopeFileName(scope)), "utf8")) as Partial<StepCacheFile>;
      if (raw.format === AGENT_STEP_CACHE_FORMAT && raw.version === AGENT_STEP_CACHE_VERSION && raw.scope === scope && raw.steps && typeof raw.steps === "object") {
        for (const [k, v] of Object.entries(raw.steps)) if (isEntry(v)) map.set(k, v);
      }
    } catch {
      // Missing or unreadable: empty.
    }
    return map;
  };
  const load = (scope: string): Promise<Map<string, StepCacheEntry>> => {
    let p = scopes.get(scope);
    if (!p) {
      p = read(scope);
      scopes.set(scope, p);
    }
    return p;
  };
  const changesOf = (scope: string): Map<string, StepCacheEntry | null> => {
    let c = pending.get(scope);
    if (!c) {
      c = new Map();
      pending.set(scope, c);
    }
    return c;
  };
  return {
    async get(scope, key) {
      return (await load(scope)).get(key);
    },
    async set(scope, key, entry) {
      const map = await load(scope);
      if (stableJson(map.get(key)) === stableJson(entry)) return;
      map.set(key, entry);
      changesOf(scope).set(key, entry);
    },
    async delete(scope, key) {
      const map = await load(scope);
      if (map.delete(key)) changesOf(scope).set(key, null);
    },
    async flush() {
      const todo = [...pending];
      pending.clear();
      if (todo.length === 0) return;
      await mkdir(dir, { recursive: true });
      for (const [scope, changes] of todo) {
        // What another process wrote since this cache read the file stays; this cache's own changes go on top.
        const map = await read(scope);
        for (const [k, v] of changes) {
          if (v === null) map.delete(k);
          else map.set(k, v);
        }
        // The entries other processes wrote become visible here too.
        const mem = await load(scope);
        for (const [k, v] of map) if (!mem.has(k) && !pending.get(scope)?.has(k)) mem.set(k, v);
        const file = join(dir, scopeFileName(scope));
        if (map.size === 0) {
          await rm(file, { force: true });
          continue;
        }
        const steps: Record<string, StepCacheEntry> = {};
        for (const k of [...map.keys()].sort()) steps[k] = map.get(k)!;
        const body: StepCacheFile = { format: AGENT_STEP_CACHE_FORMAT, version: AGENT_STEP_CACHE_VERSION, scope, steps };
        const tmp = `${file}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
        await writeFile(tmp, `${JSON.stringify(body, null, 2)}\n`, "utf8");
        await rename(tmp, file);
      }
    },
  };
}
