/** Build-time switch for the serverless single-image studio. */
export const LOCAL_ONLY =
  (import.meta.env as Record<string, string | undefined>).VITE_LOCAL_ONLY === "1";
