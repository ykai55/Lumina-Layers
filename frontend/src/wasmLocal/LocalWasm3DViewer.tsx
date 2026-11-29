/*
 * Small Three.js viewport for the browser-local result. It builds geometry
 * from the generated 3MF already held in memory; there is no backend GLB or
 * scene service involved. The model is centred and framed with a lightweight
 * orbit interaction, and every Three.js resource is released when the result
 * changes or the panel unmounts.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import Button from "../components/ui/Button";
import { parseLocalPreview3mf, type LocalPreviewScene } from "./local3mfPreview";

type ViewerStatus = "loading" | "ready" | "unavailable" | "failed";

interface LocalWasm3DViewerProps {
  bytes: Uint8Array;
  label: string;
  fallback: ReactNode;
  loadingLabel: string;
  unavailableLabel: string;
  failedLabel: string;
  resetLabel: string;
  hintLabel: string;
  className?: string;
}

const INITIAL_AZIMUTH = -Math.PI / 4;
const INITIAL_ELEVATION = Math.PI / 4.2;
const MIN_ELEVATION = 0.08;
const MAX_ELEVATION = Math.PI / 2 - 0.02;
const MIN_ZOOM = 0.45;
const MAX_ZOOM = 3;
const AUTO_ROTATE_RAD_PER_SECOND = 0.12;
const DRAG_ROTATE_RAD_PER_PIXEL = 0.007;

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function canUseLocalPreviewWebGL(): boolean {
  if (typeof WebGLRenderingContext === "undefined") return false;
  try {
    const probe = document.createElement("canvas");
    const context = probe.getContext("webgl2") ?? probe.getContext("webgl");
    if (!context) return false;
    context.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function disposeParts(
  geometries: THREE.BufferGeometry[],
  materials: THREE.Material[],
): void {
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}

interface ViewportHandle {
  reset: () => void;
  dispose: () => void;
}

function mountViewport(
  container: HTMLElement,
  canvas: HTMLCanvasElement,
  parsed: LocalPreviewScene,
): ViewportHandle {
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.MeshStandardMaterial[] = [];
  let renderer: THREE.WebGLRenderer | null = null;

  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: "low-power",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.setClearColor(0x000000, 0);

    const scene = new THREE.Scene();
    const group = new THREE.Group();
    for (const part of parsed.parts) {
      // The local mesher prints the colour face on the build plate and builds
      // the backing above it. Mirror Z and reverse the winding so the colour
      // face is visible from the default camera, matching the 2D preview.
      for (let offset = 2; offset < part.positions.length; offset += 3) {
        part.positions[offset] = -part.positions[offset];
      }
      for (let offset = 0; offset < part.indices.length; offset += 3) {
        const second = part.indices[offset + 1];
        part.indices[offset + 1] = part.indices[offset + 2];
        part.indices[offset + 2] = second;
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(part.positions, 3));
      geometry.setIndex(new THREE.BufferAttribute(part.indices, 1));
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();
      const material = new THREE.MeshStandardMaterial({
        color: new THREE.Color(part.color),
        roughness: 0.8,
        metalness: 0.0,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = part.name;
      geometries.push(geometry);
      materials.push(material);
      group.add(mesh);
    }

    scene.add(new THREE.HemisphereLight(0xffffff, 0x475569, 1.15));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.6);
    keyLight.position.set(1.5, -1.2, 2.4);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xffffff, 0.55);
    fillLight.position.set(-1.8, 1.4, 1.2);
    scene.add(fillLight);

    group.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(group);
    const center = bounds.getCenter(new THREE.Vector3());
    group.position.sub(center);
    scene.add(group);

    const size = new THREE.Vector3();
    bounds.getSize(size);
    const largest = Math.max(size.x, size.y, size.z, 1);
    const camera = new THREE.PerspectiveCamera(32, 1, Math.max(0.05, largest / 500), largest * 20);
    camera.up.set(0, 0, 1);

    let azimuth = INITIAL_AZIMUTH;
    let elevation = INITIAL_ELEVATION;
    let zoom = 1;
    let fittedDistance = largest * 2.4;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let autoRotate = !prefersReducedMotion();
    let animationFrame = 0;
    let lastFrameTime = 0;

    const updateCamera = (): void => {
      const distance = fittedDistance * zoom;
      const horizontal = Math.cos(elevation) * distance;
      camera.position.set(
        horizontal * Math.cos(azimuth),
        horizontal * Math.sin(azimuth),
        Math.sin(elevation) * distance,
      );
      camera.up.set(0, 0, 1);
      camera.lookAt(0, 0, 0);
      camera.updateProjectionMatrix();
    };

    const render = (): void => {
      updateCamera();
      renderer?.render(scene, camera);
    };

    const tick = (time: number): void => {
      if (!autoRotate) return;
      const deltaSeconds = lastFrameTime === 0 ? 0 : Math.min(0.1, (time - lastFrameTime) / 1000);
      lastFrameTime = time;
      if (deltaSeconds > 0) {
        azimuth += deltaSeconds * AUTO_ROTATE_RAD_PER_SECOND;
        render();
      }
      animationFrame = window.requestAnimationFrame(tick);
    };

    const stopAutoRotate = (): void => {
      autoRotate = false;
      if (animationFrame !== 0) {
        window.cancelAnimationFrame(animationFrame);
        animationFrame = 0;
      }
    };

    const resize = (): void => {
      const width = Math.max(1, container.clientWidth);
      const height = Math.max(1, container.clientHeight);
      renderer?.setSize(width, height, false);
      camera.aspect = width / height;
      const verticalFov = THREE.MathUtils.degToRad(camera.fov);
      const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * camera.aspect);
      fittedDistance = (largest / 2) / Math.sin(Math.min(verticalFov, horizontalFov) / 2) * 1.12;
      render();
    };

    const onPointerDown = (event: PointerEvent): void => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      stopAutoRotate();
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      canvas.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    };

    const onPointerMove = (event: PointerEvent): void => {
      if (!dragging) return;
      const deltaX = event.clientX - lastX;
      const deltaY = event.clientY - lastY;
      lastX = event.clientX;
      lastY = event.clientY;
      azimuth -= deltaX * DRAG_ROTATE_RAD_PER_PIXEL;
      elevation = THREE.MathUtils.clamp(
        elevation + deltaY * DRAG_ROTATE_RAD_PER_PIXEL,
        MIN_ELEVATION,
        MAX_ELEVATION,
      );
      render();
    };

    const onPointerUp = (event: PointerEvent): void => {
      if (!dragging) return;
      dragging = false;
      canvas.releasePointerCapture?.(event.pointerId);
    };

    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      stopAutoRotate();
      zoom = THREE.MathUtils.clamp(zoom * Math.exp(event.deltaY * 0.001), MIN_ZOOM, MAX_ZOOM);
      render();
    };

    const reset = (): void => {
      azimuth = INITIAL_AZIMUTH;
      elevation = INITIAL_ELEVATION;
      zoom = 1;
      stopAutoRotate();
      autoRotate = !prefersReducedMotion();
      lastFrameTime = 0;
      render();
      if (autoRotate) animationFrame = window.requestAnimationFrame(tick);
    };

    const observer = new ResizeObserver(resize);
    observer.observe(container);
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    resize();
    if (autoRotate) animationFrame = window.requestAnimationFrame(tick);

    return {
      reset,
      dispose: () => {
        stopAutoRotate();
        observer.disconnect();
        canvas.removeEventListener("pointerdown", onPointerDown);
        canvas.removeEventListener("pointermove", onPointerMove);
        canvas.removeEventListener("pointerup", onPointerUp);
        canvas.removeEventListener("pointercancel", onPointerUp);
        canvas.removeEventListener("wheel", onWheel);
        scene.clear();
        disposeParts(geometries, materials);
        renderer?.dispose();
        renderer?.forceContextLoss();
        renderer = null;
      },
    };
  } catch (error) {
    disposeParts(geometries, materials);
    renderer?.dispose();
    renderer?.forceContextLoss();
    throw error;
  }
}

/**
 * Persistent local 3D preview. Parsing and renderer creation are deferred to a
 * timer so the switch to 3D does not block the click that requested it.
 */
export default function LocalWasm3DViewer({
  bytes,
  label,
  fallback,
  loadingLabel,
  unavailableLabel,
  failedLabel,
  resetLabel,
  hintLabel,
  className,
}: LocalWasm3DViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const resetRef = useRef<(() => void) | null>(null);
  const [status, setStatus] = useState<ViewerStatus>("loading");

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    setStatus("loading");
    resetRef.current = null;
    let cancelled = false;
    let viewport: ViewportHandle | null = null;

    const timer = window.setTimeout(() => {
      if (cancelled) return;
      if (!canUseLocalPreviewWebGL()) {
        setStatus("unavailable");
        return;
      }
      let parsed: LocalPreviewScene;
      try {
        parsed = parseLocalPreview3mf(bytes);
      } catch {
        if (!cancelled) setStatus("failed");
        return;
      }
      if (cancelled) return;
      try {
        viewport = mountViewport(container, canvas, parsed);
        resetRef.current = viewport.reset;
        setStatus("ready");
      } catch {
        if (!cancelled) setStatus("failed");
      }
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      resetRef.current = null;
      viewport?.dispose();
    };
  }, [bytes]);

  return (
    <div
      ref={containerRef}
      data-testid="local-preview-3d"
      className={`relative h-[min(52vh,32rem)] w-full max-w-3xl overflow-hidden rounded-lg border border-[var(--surface-card-outline)] bg-[var(--surface-card)]${className ? ` ${className}` : ""}`}
    >
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={label}
        data-testid="local-preview-3d-canvas"
        className={`h-full w-full touch-none ${status === "ready" ? "block" : "hidden"}`}
      />
      {status === "ready" && (
        <>
          <p className="pointer-events-none absolute left-3 top-3 max-w-[calc(100%-1.5rem)] rounded-full bg-slate-950/55 px-2.5 py-1 text-[10px] font-medium leading-4 text-white backdrop-blur">
            {hintLabel}
          </p>
          <Button
            label={resetLabel}
            variant="secondary"
            size="sm"
            onClick={() => resetRef.current?.()}
            className="absolute bottom-3 right-3"
            data-testid="local-preview-3d-reset"
          />
        </>
      )}
      {status === "loading" && (
        <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs leading-5 text-[var(--surface-text-muted)]">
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
