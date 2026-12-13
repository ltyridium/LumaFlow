import { invoke } from "@tauri-apps/api/core";
import { open, save, confirm } from "@tauri-apps/plugin-dialog";

export { invoke, confirm };
export const pick = (extensions: string[]) =>
  open({ multiple: false, filters: [{ name: "LumaFlow", extensions }] });
export const destination = (path: string, ext: string) =>
  save({ defaultPath: path, filters: [{ name: "LumaFlow", extensions: [ext] }] });
export const point = (ms: number, song: string | null, snap: number, asMs?: boolean) =>
  invoke<number>("point", { ms, song, snap, asMs });
export function time(ms: number) {
  const n = Math.floor(ms / 1000);
  return [Math.floor(n / 60), n % 60].map((x) => String(x).padStart(2, "0")).join(":");
}
export const uid = () => crypto.randomUUID();
export function copy<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}
