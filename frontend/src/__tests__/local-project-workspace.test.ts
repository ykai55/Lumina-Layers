import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseProject, serializeProject } from "../project/archive";
import { createProjectSnapshot } from "../project/identity";
import {
  listProjectFiles,
  openProjectEntry,
  saveProjectFile,
  type ProjectFileEntry,
} from "../project/files";
import {
  listProjectRevisions,
  loadRecoverySnapshot,
  saveRecoverySnapshot,
} from "../project/recoveryStore";

function snapshot(projectId: string, revisionName: string) {
  return createProjectSnapshot({
    name: revisionName,
    workflowKinds: ["converter"],
    documents: [
      {
        documentId: "converter.main",
        kind: "converter",
        schemaVersion: 2,
        payload: { name: revisionName },
        inputRevisionIds: [],
        resourceRefs: [],
        requiredCapabilities: ["converter.recipe-v5"],
      },
    ],
    identity: { projectId, revisionId: `${projectId}-${revisionName}` },
  });
}

beforeEach(async () => {
  await Promise.all([
    new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase("lumina-project-files-v1");
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    }),
    new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase("lumina-project-recovery-v1");
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    }),
  ]);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:project");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps a saved project and its revisions after reopening the database", async () => {
  const projectId = "project-reload";
  const first = snapshot(projectId, "first");
  const saved = await saveProjectFile(first, null, false);
  expect(saved?.entry).toMatchObject({ projectId, revisionId: first.manifest.revisionId });

  await saveRecoverySnapshot(first);
  const second = snapshot(projectId, "second");
  await saveProjectFile(second, saved!.entry, false);
  await saveRecoverySnapshot(second);

  // A page reload only loses module state. The catalog and revision bytes come
  // back from IndexedDB with the same project/session identifiers.
  const entries = await listProjectFiles();
  expect(entries).toHaveLength(1);
  const entry = entries[0] as ProjectFileEntry & { bytes: Uint8Array };
  expect(entry.projectId).toBe(projectId);
  expect(entry.revisionId).toBe(second.manifest.revisionId);
  expect(new Uint8Array(entry.bytes)).toEqual(await serializeProject(second));

  const opened = await openProjectEntry(entry);
  const parsed = await parseProject(opened!.bytes);
  expect(parsed.manifest.name).toBe("second");
  expect(parsed.documents["converter.main"].payload).toEqual({ name: "second" });

  const revisions = await listProjectRevisions(projectId);
  expect(revisions.map((record) => record.revisionId)).toEqual([
    second.manifest.revisionId,
    first.manifest.revisionId,
  ]);
  const restored = await loadRecoverySnapshot(projectId, first.manifest.revisionId);
  expect(restored?.snapshot.documents["converter.main"].payload).toEqual({ name: "first" });
});
