import { existsSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = "@senly/studio-demo";
const PARTS = ["app", "reference", "data"] as const;

const docsRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(docsRoot, "public", "studio");

// Bun may hoist the workspace link to the repo root, so walk up like Node resolution does.
function findPackage(from: string): string | undefined {
	for (let dir = from; ; dir = dirname(dir)) {
		const candidate = join(dir, "node_modules", PACKAGE);
		if (existsSync(join(candidate, "package.json"))) return candidate;
		if (dirname(dir) === dir) return undefined;
	}
}

const packageDir = findPackage(docsRoot);
if (packageDir === undefined) {
	throw new Error(
		`${PACKAGE} is not installed. Run \`bun install\` at the repo root.`,
	);
}

const dist = join(packageDir, "dist");
const missing = PARTS.filter((part) => !existsSync(join(dist, part)));
if (missing.length > 0) {
	throw new Error(
		`${PACKAGE} has no build output for ${missing.join(", ")} in ${dist}. Run \`bun run --filter ${PACKAGE} build\` first.`,
	);
}

for (const part of PARTS) {
	const destination = join(target, part);
	await rm(destination, { recursive: true, force: true });
	await cp(join(dist, part), destination, { recursive: true });
}

console.log(`Copied ${PACKAGE} (${PARTS.join(", ")}) to public/studio.`);
