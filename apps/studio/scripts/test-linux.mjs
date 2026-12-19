import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const studio = fileURLToPath(new URL("../../../Studio.sh", import.meta.url));

function shell(t) {
  const home = mkdtempSync(join(tmpdir(), "studio tools "));
  t.after(() => rmSync(home, { recursive: true }));
  // Hide system Node and Rust even on a fully provisioned runner.
  for (const tool of ["bash", "dirname", "id", "sort"])
    symlinkSync(`/usr/bin/${tool}`, join(home, tool));
  function stub(path, body) {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "#!/bin/bash\n" + body + "\n", { mode: 0o755 });
  }
  const env = { PATH: home, HOME: home, NVM_DIR: join(home, "nvm"), FNM_DIR: join(home, "fnm") };
  const run = (...args) => spawnSync(studio, args, { cwd: home, env, encoding: "utf8" });
  return { run, stub };
}

for (const bin of ["nvm/versions/node/v24/bin", "fnm/node-versions/v24/installation/bin"]) {
  test(`build exports ${bin} to child processes`, (t) => {
    const { run, stub } = shell(t);
    stub(".cargo/bin/rustc", "exit 0");
    stub(".cargo/bin/cargo", '[[ " $* " == *" --locked "* ]]');
    stub(`${bin}/node`, "npm run build");
    stub(`${bin}/npm`, 'if [[ $1 == run ]]; then command -v cargo; echo "$0"; fi');
    const result = run("build");
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(`/${bin}/npm`));
    assert.ok(result.stdout.includes("/.cargo/bin/cargo"));
  });
}

test("env propagates tool failures and keeps optional checks nonfatal", (t) => {
  const { run, stub } = shell(t);
  stub(".cargo/bin/cargo", 'echo "cargo"; exit 1');
  stub(".cargo/bin/rustc", "echo rustc");
  const failed = run("env", "--json");
  assert.equal(failed.status, 1, failed.stderr);
  assert.equal(JSON.parse(failed.stdout).core_missing, 1);
  stub(".cargo/bin/cargo", "echo 'cargo | \"stable\"'");
  const ready = run("env", "--json");
  assert.equal(ready.status, 0, ready.stderr);
  const { ok, checks } = JSON.parse(ready.stdout);
  assert.equal(ok, true);
  assert.equal(checks.find((item) => item.name === "Rust cargo").detail, 'cargo | "stable"');
  assert.equal(run("env", "--invalid").status, 2);
});
