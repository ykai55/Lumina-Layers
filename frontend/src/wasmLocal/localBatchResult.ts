/*
 * Present a browser-local batch archive through the shared batch result model.
 *
 * The local queue writes its own manifest, but the UI keeps rendering the same
 * `BatchResponse` shape as the backend batch page. Object URLs created here are
 * owned by the caller and must be released with `revoke`.
 */

import type { BatchResponse } from "../api/types";
import type {
  LocalBatchArchive,
  LocalBatchManifestFile,
} from "./localBatch";
import type { LocalWasmIssue } from "./prepareLocalExport";

export interface LocalBatchPresentation {
  response: BatchResponse;
  archiveFilename: string;
  revoke: () => void;
}

export interface LocalBatchPresentationOptions {
  /** Translate local issue keys with the active UI language. */
  translate?: (key: string) => string;
}

function issueText(
  issue: LocalWasmIssue,
  translate: LocalBatchPresentationOptions["translate"],
): string {
  const text = translate ? translate(issue.key) : issue.key;
  return issue.detail ? `${text} (${issue.detail})` : text;
}

function itemError(
  file: LocalBatchManifestFile,
  translate: LocalBatchPresentationOptions["translate"],
): string | undefined {
  if (file.status === "success") return undefined;
  const message = file.error
    ? (translate ? translate(file.error) : file.error)
    : null;
  const issues = file.issues.map((issue) => issueText(issue, translate));
  return [message, ...issues].filter(Boolean).join("; ") || undefined;
}

function fileMimeType(file: LocalBatchManifestFile): string {
  return file.package === "zip" ? "application/zip" : "model/3mf";
}

export function presentLocalBatchResult(
  archive: LocalBatchArchive,
  options: LocalBatchPresentationOptions = {},
): LocalBatchPresentation {
  const urls: string[] = [];
  const urlFor = (bytes: Uint8Array, type: string): string => {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    urls.push(url);
    return url;
  };

  const succeeded = archive.manifest.summary.succeeded;
  const total = archive.manifest.summary.total;
  const zipUrl = succeeded > 0
    ? urlFor(archive.bytes, "application/zip")
    : null;
  const results = archive.manifest.files.map((file) => {
    const bytes = file.output ? archive.entries[file.output] : undefined;
    return {
      filename: file.status === "success"
        ? file.output ?? file.source
        : file.source,
      status: file.status,
      error: itemError(file, options.translate),
      download_url:
        file.status === "success" && bytes
          ? urlFor(bytes, fileMimeType(file))
          : null,
    };
  });

  let revoked = false;
  return {
    response: {
      status:
        succeeded === 0 ? "failed" : succeeded < total ? "partial" : "ok",
      message: archive.filename,
      download_url: zipUrl,
      preview_3d_url: null,
      results,
      // Local warnings are free-form strings without stable backend codes, so
      // they are not dressed up as backend WarningEntry values.
      warnings: [],
    },
    archiveFilename: archive.filename,
    revoke: () => {
      if (revoked) return;
      revoked = true;
      for (const url of urls) URL.revokeObjectURL(url);
    },
  };
}
