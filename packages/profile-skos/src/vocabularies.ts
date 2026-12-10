/**
 * Known vocabularies and how a tool argument becomes one.
 *
 * The profile knows no vocabulary itself: a deployment passes its own list (`createSkosProfile({ vocabularies })`).
 * `vocab` may be an id from that list, the base URL of a listed instance, or the address of any other vocabulary
 * service: an adapter that recognizes the address reads it (`recognizes`), else the TemaTres adapter. Every request still goes through the core's guards, so a
 * deployment's allowlist decides what is reachable.
 */

import type { InstanceEntry } from "@ondata-extended/profile-contract";
import { createInstanceRegistry } from "@ondata-extended/core";
import type { Note, VocabularyAdapter, VocabularyInstance } from "./model.js";
import { temaTresAdapter } from "./adapters/tematres/adapter.js";
import { skosmosAdapter } from "./adapters/skosmos/adapter.js";
import { kbAdapter } from "./adapters/kb/adapter.js";
import { sparqlAdapter } from "./adapters/sparql/adapter.js";
import { withSnapshot } from "./snapshot.js";

export interface VocabExt {
  adapter: string;
  defaultLang?: string;
  title?: string;
  /** The text before the id in concept URIs, as the instance's SKOS export writes them. */
  conceptUriBase?: string;
  /**
   * For an adapter that reads a separate service endpoint (the SPARQL adapter): its URL, whose host must be allowed like
   * any other. The base URL then names the vocabulary (its concept scheme URI) and is never requested.
   */
  endpoint?: string;
  /**
   * A full snapshot of the vocabulary (NDJSON, one SKOS concept per line), kept in memory and revalidated at most once a
   * minute; the adapter answers what the snapshot cannot (src/snapshot.ts). Its host must be allowed like any other.
   */
  snapshotUrl?: string;
  /**
   * The SKOS note property of the instance's own note types, by the backend's code, as its SKOS export writes them
   * (e.g. `{ CH: "changeNote" }`). The adapter's defaults apply to the rest.
   */
  noteTypes?: Readonly<Record<string, Note["type"]>>;
  /**
   * Write access to this vocabulary: the backend's write endpoint (HTTPS, allowed like any other host) and the name of
   * the config setting that holds its key, e.g. `WRITE_KEY_EXAMPLE` (so `VOCAB_WRITE_KEY_EXAMPLE` with the prefix `VOCAB`). Only
   * then are the change tools offered, and only for vocabularies listed with it.
   */
  write?: { url: string; keySetting: string };
}

export const ADAPTERS: Record<string, VocabularyAdapter> = { [temaTresAdapter.id]: temaTresAdapter, [skosmosAdapter.id]: skosmosAdapter, [kbAdapter.id]: kbAdapter, [sparqlAdapter.id]: sparqlAdapter };

/**
 * The adapter for a base URL that is not on the deployment's list and that no adapter recognizes (TemaTres's addresses
 * have no shape of their own: any path may hold its services.php).
 */
export const ADDRESS_ADAPTER: VocabularyAdapter = temaTresAdapter;

/** The adapter for an unlisted address: the first that recognizes it, else ADDRESS_ADAPTER. */
export function adapterForAddress(url: URL): VocabularyAdapter {
  return Object.values(ADAPTERS).find((a) => a.recognizes?.(url)) ?? ADDRESS_ADAPTER;
}

/**
 * The adapters whose sentences go into the tools' descriptions: those of the deployment's list, and the one for an
 * unlisted address that none recognizes. An adapter reached only by recognizing an address adds none, so a
 * deployment's descriptions do not speak of backends it does not list (its error hints still apply).
 */
export function adaptersInUse(entries: readonly InstanceEntry<VocabExt>[] = []): VocabularyAdapter[] {
  const ids = new Set([...entries.map((e) => e.ext.adapter), ADDRESS_ADAPTER.id]);
  return [...ids].map((id) => ADAPTERS[id]).filter((a): a is VocabularyAdapter => a !== undefined);
}

export class UnknownVocabularyError extends Error {
  /** True when no vocabulary was given and the deployment has no default. */
  readonly noDefault: boolean;
  constructor(value: string) {
    super(value
      ? `Unknown vocabulary "${value}". Use a known id or the base URL of a vocabulary service.`
      : "No vocabulary given, and this server has no default vocabulary. Pass the base URL of a vocabulary service as `vocab`.");
    this.name = "UnknownVocabularyError";
    this.noDefault = value === "";
  }
}

export function createResolver(entries: readonly InstanceEntry<VocabExt>[] = []) {
  const registry = createInstanceRegistry(entries);
  // The deployment's first vocabulary is the default; the order of its list is the setting (no config override, so
  // the `vocab` argument's description, written from the same list, always names the right default).
  const defaultId = entries[0]?.id;

  return {
    registry,
    resolve(value: string | undefined): { instance: VocabularyInstance; adapter: VocabularyAdapter } {
      const wanted = value?.trim() || defaultId;
      if (!wanted) throw new UnknownVocabularyError("");
      const entry = registry.find(wanted);
      if (entry) {
        const adapter = ADAPTERS[entry.ext.adapter];
        if (!adapter) throw new Error(`No adapter "${entry.ext.adapter}" for vocabulary "${entry.id}"`);
        return {
          instance: {
            id: entry.id,
            baseUrl: entry.baseUrl,
            adapter: entry.ext.adapter,
            ...(entry.ext.defaultLang ? { defaultLang: entry.ext.defaultLang } : {}),
            ...(entry.ext.conceptUriBase ? { conceptUriBase: entry.ext.conceptUriBase } : {}),
            ...(entry.ext.endpoint ? { endpoint: entry.ext.endpoint } : {}),
            ...(entry.ext.noteTypes ? { noteTypes: entry.ext.noteTypes } : {}),
            ...(entry.ext.write ? { write: { url: entry.ext.write.url, keySetting: entry.ext.write.keySetting } } : {})
          },
          adapter: entry.ext.snapshotUrl ? withSnapshot(adapter, entry.ext.snapshotUrl) : adapter
        };
      }
      let url: URL;
      try {
        url = new URL(wanted);
      } catch {
        throw new UnknownVocabularyError(wanted);
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new UnknownVocabularyError(wanted);
      const adapter = adapterForAddress(url);
      return { instance: { id: url.toString(), baseUrl: url.toString(), adapter: adapter.id }, adapter };
    }
  };
}
