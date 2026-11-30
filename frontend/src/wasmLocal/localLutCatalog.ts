/*
 * Adapt the IndexedDB LUT library to the existing LUT manager catalog shapes.
 * Display names are made unique within one listing so the original dropdowns
 * and detail selectors keep working without a second UI.
 */

import type {
  ColorMode,
  LutDetailsCatalogGroup,
  LutDetailsCatalogItem,
  LutInfo,
} from "../api/types";
import { listLocalLuts, type LocalLutEntry } from "./localLutStorage";

export interface LocalLutCatalogEntry {
  entry: LocalLutEntry;
  displayName: string;
}

function sortedEntries(entries: LocalLutEntry[]): LocalLutEntry[] {
  return [...entries].sort(
    (left, right) =>
      right.importedAt.localeCompare(left.importedAt) ||
      left.name.localeCompare(right.name) ||
      left.id.localeCompare(right.id),
  );
}

export function localLutCatalogFromEntries(
  input: LocalLutEntry[],
): LocalLutCatalogEntry[] {
  const counts = new Map<string, number>();
  return sortedEntries(input).map((entry) => {
    const seen = (counts.get(entry.name) ?? 0) + 1;
    counts.set(entry.name, seen);
    return {
      entry,
      displayName: seen === 1 ? entry.name : `${entry.name} (${seen})`,
    };
  });
}

export async function listLocalLutCatalog(): Promise<LocalLutCatalogEntry[]> {
  return localLutCatalogFromEntries(await listLocalLuts());
}

export function localLutInfo(entry: LocalLutCatalogEntry): LutInfo {
  return {
    name: entry.displayName,
    color_mode: entry.entry.colorMode as ColorMode,
    path: entry.entry.id,
  };
}

const SEARCH_SEPARATOR = /[\s\-_&/\\]+/g;

function searchTokens(entry: LocalLutCatalogEntry): string[] {
  const tokens = new Set<string>();
  for (const value of [
    entry.displayName,
    entry.entry.fileName,
    entry.entry.colorMode,
  ]) {
    const normalized = value.toLowerCase().replace(SEARCH_SEPARATOR, "");
    if (normalized) tokens.add(normalized);
  }
  return [...tokens];
}

export function localLutDetailsCatalog(
  entries: LocalLutCatalogEntry[],
): LutDetailsCatalogGroup[] {
  if (entries.length === 0) return [];
  return [
    {
      manufacturer: "Local",
      items: entries.map((entry): LutDetailsCatalogItem => ({
        name: entry.displayName,
        path: entry.entry.id,
        color_mode: entry.entry.colorMode,
        source_kind: "legacy_lookup",
        manufacturer: "Local",
        material_type: "",
        manufacturer_source: "local-library",
        material_source: "local-library",
        search_tokens: searchTokens(entry),
      })),
    },
  ];
}
