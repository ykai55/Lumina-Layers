import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

import { DIRECTORIES, FILES, PYTHON_ASSETS, PYTHON_FILES } from "../sync-wasm-local.mjs";
import { readLock } from "../wasm-local-lock.mjs";

const execFileAsync = promisify(execFile);
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "sync-wasm-local.mjs");
const fixtures = [];

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function createFixture() {
  const root = await mkdtemp(path.join(tmpdir(), "lumina-wasm-lock-"));
  fixtures.push(root);
  const kernel = path.join(root, "kernel");
  for (const [relative] of FILES) {
    const file = path.join(kernel, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `fixture:${relative}\n`);
  }
  for (const [relative] of DIRECTORIES) {
    const directory = path.join(kernel, relative);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "fixture.bin"), `fixture:${relative}\n`);
  }
  return { root, kernel, lock: path.join(root, "wasm-local.lock.json") };
}

async function runSync(args, fixture) {
  try {
    const result = await execFileAsync(process.execPath, [SCRIPT, ...args], {
      cwd: path.dirname(path.dirname(SCRIPT)),
      env: {
        ...process.env,
        LUMINA_WASM_LOCAL_SOURCE: fixture.kernel,
        LUMINA_WASM_LOCAL_LOCK: fixture.lock,
      },
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    return {
      code: typeof error.code === "number" ? error.code : 1,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? "",
    };
  }
}

describe("wasm-local lock check", () => {
  it("accepts a fixture whose kernel, overrides and generated files match", async () => {
    const fixture = await createFixture();
    const update = await runSync(["--update-lock"], fixture);
    expect(update.code, update.stderr).toBe(0);

    const lock = await readLock(fixture.lock);
    expect(Object.keys(lock.kernel)).toHaveLength(FILES.length + DIRECTORIES.length);
    expect(Object.keys(lock.overrides)).toHaveLength(3);
    // The third override (mesh-roles.mjs) is not a kernel file; the Python
    // bridge files and LUT assets are copied from this repository.
    expect(Object.keys(lock.generated)).toHaveLength(
      FILES.length +
        DIRECTORIES.length +
        1 +
        PYTHON_FILES.length +
        PYTHON_ASSETS.length,
    );

    const check = await runSync(["--check"], fixture);
    expect(check.code, check.stderr).toBe(0);
    expect(check.stdout).toContain("hashes match");
  });

  it("fails when a kernel file changes after the lock was written", async () => {
    const fixture = await createFixture();
    expect((await runSync(["--update-lock"], fixture)).code).toBe(0);
    await writeFile(path.join(fixture.kernel, "integration-app/mesher.mjs"), "changed\n");

    const check = await runSync(["--check"], fixture);
    expect(check.code).toBe(1);
    expect(check.stderr).toContain("wasm-local kernel baseline changed");
    expect(check.stderr).toContain("integration-app/mesher.mjs");
    expect(check.stderr).toContain("--update-lock");
  });

  it("fails when the lock records a different generated hash", async () => {
    const fixture = await createFixture();
    expect((await runSync(["--update-lock"], fixture)).code).toBe(0);
    const lock = JSON.parse(await readFile(fixture.lock, "utf8"));
    lock.generated["pipeline-worker.js"] = "0".repeat(64);
    await writeFile(fixture.lock, `${JSON.stringify(lock, null, 2)}\n`);

    const check = await runSync(["--check"], fixture);
    expect(check.code).toBe(1);
    expect(check.stderr).toContain("generated runtime does not match");
    expect(check.stderr).toContain("pipeline-worker.js");
  });

  it("fails when a locked kernel directory gains an unrecorded file", async () => {
    const fixture = await createFixture();
    expect((await runSync(["--update-lock"], fixture)).code).toBe(0);
    await writeFile(
      path.join(fixture.kernel, "integration-app/vendor/neroued/extra.bin"),
      "extra\n",
    );

    const check = await runSync(["--check"], fixture);
    expect(check.code).toBe(1);
    expect(check.stderr).toContain("is not recorded in the lock");
    expect(check.stderr).toContain("extra.bin");
  });
});
