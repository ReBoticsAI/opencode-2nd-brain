// Build runtime JavaScript into dist/ for npm publishing and managed installs.
// Node refuses TypeScript type stripping for files inside node_modules, so the
// CLI and server plugin shipped via npm must be compiled JS. SQL migrations are
// copied next to the compiled migrate.js (which resolves them relative to itself).
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const tsc = join(root, "node_modules", "typescript", "bin", "tsc");

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const args = [tsc, "-p", join(root, "tsconfig.build.json")];
if (process.platform === "win32") {
  // Invoke TypeScript's JS entry directly with node so no .cmd shim is needed.
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
} else {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const migrationsSrc = join(root, "src", "core", "migrations");
const migrationsDest = join(dist, "core", "migrations");
if (!existsSync(join(dist, "cli.js"))) {
  console.error("Build failed: dist/cli.js was not produced.");
  process.exit(1);
}
mkdirSync(migrationsDest, { recursive: true });
cpSync(migrationsSrc, migrationsDest, { recursive: true, force: true });

console.log("Built dist/ (compiled runtime + migrations)");
