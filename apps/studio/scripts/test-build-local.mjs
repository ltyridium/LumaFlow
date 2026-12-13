import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { buildLocal } from "./build-local.mjs";

function fixture(t) {
  const prefix = join(resolve(tmpdir()), "lumaflow-frontend-");
  const root = mkdtempSync(prefix);
  t.after(() => {
    assert.equal(resolve(root), root);
    assert.ok(root.startsWith(prefix));
    rmSync(root, { recursive: true });
  });
  function write(name, text) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  write("src/card.vue", "a");
  write("index.html", "entry");
  function compile() {
    write("dist/index.html", "built");
    write("dist/assets/app.js", "app");
  }
  const run = (build = compile) => buildLocal(root, build);
  assert.equal(run(), true);
  assert.equal(run(), false);
  return { root, run, write, compile };
}

test("tracks frontend changes and all output files, ignoring Rust edits", (t) => {
  const { root, run, write } = fixture(t);
  write("src-tauri/src/lib.rs", "changed");
  assert.equal(run(), false);
  for (const name of [
    "src/card.vue",
    "index.html",
    "public/icon.png",
    "vite.config.ts",
    "tsconfig.json",
    ".env.production.local",
    "package-lock.json",
    "node_modules/.package-lock.json",
    "dist/assets/app.js",
    "dist/assets/extra.js",
  ]) {
    write(name, "b");
    assert.equal(run(), true, name);
    assert.equal(run(), false, name);
  }
  for (const name of ["src/card.vue", "dist/index.html", "dist/assets/app.js"]) {
    unlinkSync(join(root, name));
    assert.equal(run(), true, name);
  }
});

test("never reuses output from a failed or interrupted build", (t) => {
  const { run, write, compile } = fixture(t);
  write("src/card.vue", "b");
  assert.throws(
    () =>
      run(() => {
        throw Error("failed");
      }),
    /failed/,
  );
  write("src/card.vue", "a");
  assert.equal(run(), true);
  write("src/card.vue", "b");
  assert.throws(
    () =>
      run(() => {
        compile();
        write("src/card.vue", "c");
      }),
    /changed during build/,
  );
  assert.equal(run(), true);
});
