// Studio.cmd and Studio.sh share this cache. A fresh checkout always runs the full build.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

function digest(root, paths) {
  const files = [];
  function visit(name) {
    const path = join(root, name);
    if (statSync(path).isDirectory()) {
      for (const child of readdirSync(path).sort()) visit(name + "/" + child);
    } else {
      files.push([name, sha256(readFileSync(path))]);
    }
  }
  for (const name of paths.sort()) visit(name);
  return sha256(JSON.stringify(files));
}

function inputs(root) {
  const paths = readdirSync(root).filter((name) =>
    /^(src|public|\.env(\..*)?|\..*rc.*|.*\.(html|css|json|[cm]?[jt]s))$/.test(name),
  );
  if (existsSync(join(root, "node_modules/.package-lock.json")))
    paths.push("node_modules/.package-lock.json");
  const env = Object.entries(process.env)
    .filter(([key]) => /^(VITE_|TAURI_|NODE_ENV$|NODE_OPTIONS$|BROWSERSLIST)/i.test(key))
    .sort();
  return sha256(JSON.stringify([process.version, env, digest(root, paths)]));
}

function output(root) {
  if (!statSync(join(root, "dist/index.html"), { throwIfNoEntry: false })?.isFile()) return;
  return digest(root, ["dist"]);
}

function npmBuild(root) {
  const windows = process.platform === "win32";
  const run = spawnSync(
    windows ? "cmd.exe" : "npm",
    windows ? ["/d", "/c", "npm.cmd run build"] : ["run", "build"],
    { cwd: root, stdio: "inherit" },
  );
  if (run.error) throw run.error;
  if (run.status !== 0) throw Error("Studio frontend build failed.");
}

export function buildLocal(root, build = npmBuild) {
  const stamp = join(root, "node_modules/.cache/lumaflow-studio/frontend.sha256");
  const before = inputs(root);
  const cached = existsSync(stamp) ? readFileSync(stamp, "utf8") : "";
  if (cached.startsWith(before + " ") && cached.slice(before.length + 1) === output(root))
    return false;

  // Never certify stale output after a failed build or an edit during compilation.
  rmSync(stamp, { force: true });
  build(root);
  const after = output(root);
  if (!after) throw Error("Studio build did not produce dist/index.html.");
  if (before !== inputs(root)) throw Error("Frontend changed during build. Please rebuild.");
  mkdirSync(dirname(stamp), { recursive: true });
  writeFileSync(stamp, before + " " + after);
  return true;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (!buildLocal(fileURLToPath(new URL("../", import.meta.url))))
      console.log("Studio frontend is up to date. Reusing dist.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
