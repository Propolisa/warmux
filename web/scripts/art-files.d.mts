/** The images under `prefix` with a mesh: their path, mesh file (gunzipped) and original's alpha (0-255). */
export function withArt(prefix: string): { path: string; mesh: ArrayBuffer; alpha: { width: number; height: number; at(x: number, y: number): number } }[]
