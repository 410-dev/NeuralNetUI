import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const agent = (name: string) => fileURLToPath(new URL(`../vm-agent/${name}`, import.meta.url));
const python = spawnSync("python3", ["--version"]).status === 0;

// The computer's own server is one Python file with its own tests; they run here so a change cannot skip them.
test("the virtual computer server passes its own tests", { skip: python ? false : "python3 is not installed" }, () => {
  for (const file of ["test_cookies.py", "test_workspace.py"]) {
    const run = spawnSync("python3", ["-B", agent(file)], { encoding: "utf8", timeout: 180_000 });
    assert.equal(run.status, 0, run.stderr);
  }
});
