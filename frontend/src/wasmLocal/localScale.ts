/*
 * Shared high-fidelity raster scale.
 *
 * The browser-local pipeline and the backend both use the scale in
 * core/pipeline/processing_ops/raster_scale.py. This constant keeps the
 * displayed plan and the batch manifest on the same grid; the worker computes
 * the authoritative target size from the decoded image.
 */

export const LOCAL_HIGH_FIDELITY_PIXELS_PER_MM = 10;
export const LOCAL_HIGH_FIDELITY_PIXEL_MM = 1 / LOCAL_HIGH_FIDELITY_PIXELS_PER_MM;

export function localHighFidelityPixelSize(
  targetWidthMm: number,
  targetHeightMm: number,
): { width: number; height: number } {
  const width = Math.max(
    1,
    Math.trunc(targetWidthMm * LOCAL_HIGH_FIDELITY_PIXELS_PER_MM),
  );
  const height = Math.max(
    1,
    Math.trunc((width * targetHeightMm) / Math.max(targetWidthMm, 1e-9)),
  );
  return { width, height };
}
