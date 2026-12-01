/*
 * Thin browser loader for the local 3D result.
 *
 * Rendering stays in the shared Scene3D component. This wrapper only checks
 * WebGL availability, turns the mesh worker's viewer meshes into a GLB Blob
 * URL, and keeps the 2D material map as the fallback when WebGL or the export
 * is unavailable. It deliberately contains no renderer, camera or controls.
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Scene3D from "../components/Scene3D";
import type { LocalWasmResult } from "./localExport";
import {
  buildLocalModelGlb,
  canUseLocalModelWebGL,
  selectLocalPreviewMeshes,
} from "./localModelGlb";

type LocalScene3DStatus = "loading" | "ready" | "unavailable" | "failed";

interface LocalScene3DPreviewProps {
  result?: LocalWasmResult;
  /** Bridge-produced GLB URL; skips the local mesh-to-GLB conversion. */
  sourceModelUrl?: string | null;
  label: string;
  fallback: ReactNode;
  loadingLabel: string;
  unavailableLabel: string;
  failedLabel: string;
  className?: string;
}

export default function LocalScene3DPreview({
  result,
  sourceModelUrl,
  label,
  fallback,
  loadingLabel,
  unavailableLabel,
  failedLabel,
  className,
}: LocalScene3DPreviewProps) {
  const [status, setStatus] = useState<LocalScene3DStatus>("loading");
  const [modelUrl, setModelUrl] = useState<string | null>(null);
  const modelBounds = useMemo(() => {
    const meshes = selectLocalPreviewMeshes(result?.viewerMeshes ?? []);
    if (meshes.length === 0) return null;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let maxZ = 0;
    for (const mesh of meshes) {
      minX = Math.min(minX, mesh.bbox.min[0]);
      maxX = Math.max(maxX, mesh.bbox.max[0]);
      minY = Math.min(minY, mesh.bbox.min[1]);
      maxY = Math.max(maxY, mesh.bbox.max[1]);
      maxZ = Math.max(maxZ, mesh.bbox.max[2] - mesh.bbox.min[2]);
    }
    return { minX, maxX, minY, maxY, maxZ };
  }, [result]);

  useEffect(() => {
    if (!canUseLocalModelWebGL()) {
      setModelUrl(null);
      setStatus("unavailable");
      return;
    }
    if (sourceModelUrl) {
      setModelUrl(sourceModelUrl);
      setStatus("ready");
      return;
    }
    const meshes = result?.viewerMeshes ?? [];
    if (meshes.length === 0) {
      setModelUrl(null);
      setStatus("failed");
      return;
    }

    let cancelled = false;
    let url: string | null = null;
    setModelUrl(null);
    setStatus("loading");
    const timer = window.setTimeout(() => {
      void buildLocalModelGlb(meshes).then((blob) => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setModelUrl(url);
        setStatus("ready");
      }).catch(() => {
        if (!cancelled) setStatus("failed");
      });
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (url) {
        const ownedUrl = url;
        // Scene3D's shared GLTF cache releases this URL shortly after unmount.
        window.setTimeout(() => URL.revokeObjectURL(ownedUrl), 1500);
      }
    };
  }, [result, sourceModelUrl]);

  return (
    <div
      data-testid="local-preview-3d"
      data-preview-status={status}
      data-model-url={modelUrl ?? undefined}
      aria-label={label}
      className={`relative h-[min(52vh,32rem)] w-full max-w-3xl shrink-0 overflow-hidden rounded-lg border border-[var(--surface-card-outline)] bg-[var(--surface-card)]${className ? ` ${className}` : ""}`}
    >
      {status === "ready" && modelUrl && (
        <Scene3D
          modelUrl={modelUrl}
          localOnly
          localModelBounds={modelBounds}
        />
      )}
      {status === "loading" && (
        <div
          role="status"
          className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs leading-5 text-[var(--surface-text-muted)]"
        >
          {loadingLabel}
        </div>
      )}
      {(status === "unavailable" || status === "failed") && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-3">
          <div className="flex min-h-0 max-h-[72%] w-full items-center justify-center overflow-hidden">
            {fallback}
          </div>
          <p
            role="status"
            data-testid="local-preview-3d-status"
            className="max-w-md text-center text-[11px] leading-4 text-[var(--surface-text-muted)]"
          >
            {status === "unavailable" ? unavailableLabel : failedLabel}
          </p>
        </div>
      )}
    </div>
  );
}
