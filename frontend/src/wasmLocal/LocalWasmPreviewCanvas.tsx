import { useEffect, useRef } from "react";
import type { LocalWasmPreview } from "./localExport";

interface LocalWasmPreviewCanvasProps {
  preview: LocalWasmPreview;
  label: string;
  className?: string;
}

/**
 * Renders the worker's one-pixel-per-mesh-cell top-layer material map. The
 * canvas keeps the native preview resolution and lets CSS scale it without
 * smoothing, so the material boundaries stay visible.
 */
export default function LocalWasmPreviewCanvas({
  preview,
  label,
  className,
}: LocalWasmPreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    if (preview.width <= 0 || preview.height <= 0) return;
    if (preview.rgba.length !== preview.width * preview.height * 4) return;
    const image = context.createImageData(preview.width, preview.height);
    image.data.set(preview.rgba);
    context.putImageData(image, 0, 0);
  }, [preview]);

  return (
    <canvas
      ref={canvasRef}
      width={preview.width}
      height={preview.height}
      role="img"
      aria-label={label}
      className={className}
      style={{ imageRendering: "pixelated" }}
    />
  );
}
