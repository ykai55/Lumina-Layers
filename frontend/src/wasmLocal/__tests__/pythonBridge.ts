import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export const REPO_ROOT = path.resolve(process.cwd(), "..");
const BRIDGE_DIR = path.resolve(process.cwd(), "src/wasmLocal/python-bridge");

function pythonExecutable(): string {
  const venvPython = path.join(
    REPO_ROOT,
    ".venv",
    process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
  );
  if (process.env.LUMINA_PYTHON) return process.env.LUMINA_PYTHON;
  if (existsSync(venvPython)) return venvPython;
  return process.platform === "win32" ? "python" : "python3";
}

/**
 * Run a Python snippet against the same shared modules the Pyodide worker
 * loads. The snippet must print one JSON value on stdout.
 */
export function runPythonBridgeTest(script: string): unknown {
  const pythonPath = [REPO_ROOT, BRIDGE_DIR, process.env.PYTHONPATH]
    .filter(Boolean)
    .join(path.delimiter);
  const run = spawnSync(pythonExecutable(), ["-c", script], {
    cwd: REPO_ROOT,
    env: { ...process.env, PYTHONPATH: pythonPath },
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) {
    throw new Error(
      `python bridge test failed (${run.status}):\n${run.stderr || run.stdout}`,
    );
  }
  const stdout = run.stdout.trim();
  if (!stdout) {
    throw new Error(`python bridge test printed no result:\n${run.stderr}`);
  }
  return JSON.parse(stdout);
}
