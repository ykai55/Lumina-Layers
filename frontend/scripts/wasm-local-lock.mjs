/*
 * SHA-256 lock helpers for sync-wasm-local.mjs.
 *
 * The browser-local runtime is copied from an unversioned kernel checkout. The
 * lock file records the exact kernel, override and generated file hashes so a
 * kernel update cannot silently replace reviewed worker overrides.
 */
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

export const LOCK_SCHEMA = "lumina-wasm-local-lock-v1";

export function sha256Bytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function sha256File(file) {
  return sha256Bytes(await readFile(file));
}

/** Hash every regular file below `root`, keyed by its POSIX relative path. */
export async function hashTree(root) {
  const hashes = {};
  async function walk(directory, prefix) {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(absolute, relative);
      } else if (entry.isFile()) {
        hashes[relative] = await sha256File(absolute);
      }
    }
  }
  await walk(root, "");
  return hashes;
}

function hashShape(value) {
  return Object.fromEntries(
    Object.entries(value).map(([key, hash]) => [key, String(hash)]),
  );
}

/**
 * Compare a locked hash map with what is on disk. Returns human-readable
 * problems; an empty list means the two maps are identical.
 */
export function compareHashes(expected, actual, label) {
  const problems = [];
  for (const key of Object.keys(expected).sort()) {
    if (!(key in actual)) {
      problems.push(`${label}: ${key} is listed in the lock but is missing`);
    } else if (actual[key] !== expected[key]) {
      problems.push(
        `${label}: ${key}\n    expected ${expected[key]}\n    got      ${actual[key]}`,
      );
    }
  }
  for (const key of Object.keys(actual).sort()) {
    if (!(key in expected)) {
      problems.push(`${label}: ${key} is not recorded in the lock`);
    }
  }
  return problems;
}

export async function readLock(file) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    throw new Error(
      `cannot read wasm-local lock ${file}: ${error instanceof Error ? error.message : error}`,
    );
  }
  if (parsed?.schema !== LOCK_SCHEMA) {
    throw new Error(
      `${file}: expected schema ${LOCK_SCHEMA}, found ${JSON.stringify(parsed?.schema)}`,
    );
  }
  for (const section of ["kernel", "overrides", "generated"]) {
    if (!parsed[section] || typeof parsed[section] !== "object") {
      throw new Error(`${file}: missing "${section}" hash section`);
    }
    parsed[section] = hashShape(parsed[section]);
  }
  return parsed;
}

export async function writeLock(file, lock) {
  const ordered = {
    schema: LOCK_SCHEMA,
    kernel: Object.fromEntries(Object.entries(lock.kernel).sort(([a], [b]) => a.localeCompare(b))),
    overrides: Object.fromEntries(
      Object.entries(lock.overrides).sort(([a], [b]) => a.localeCompare(b)),
    ),
    generated: Object.fromEntries(
      Object.entries(lock.generated).sort(([a], [b]) => a.localeCompare(b)),
    ),
  };
  await writeFile(file, `${JSON.stringify(ordered, null, 2)}\n`);
}
