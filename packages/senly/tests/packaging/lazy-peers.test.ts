import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

const run = promisify(execFile);

const packageRoot = resolve(import.meta.dirname, "../..");

const LAZY_PEERS = ["viem", "@solana/kit", "@solana-program/token"];

const STATIC_IMPORT =
	/^[ \t]*(?:import|export)\b(?:[^"';]*?\bfrom)?[ \t]*["']([^"']+)["']/gm;

let outdir = "";
let entries: string[] = [];

beforeAll(async () => {
	const manifest: { scripts: Record<string, string> } = JSON.parse(
		await readFile(join(packageRoot, "package.json"), "utf8"),
	);
	const [command = "", ...args] =
		manifest.scripts["build:js:node"]?.split(" ") ?? [];
	const root = resolve(packageRoot, args[args.indexOf("--root") + 1] ?? "");
	outdir = await mkdtemp(join(tmpdir(), "senly-node-build-"));
	args[args.indexOf("--outdir") + 1] = outdir;
	entries = args
		.filter((arg) => arg.endsWith(".ts"))
		.map((entry) =>
			join(outdir, resolve(packageRoot, entry).slice(root.length)).replace(
				/\.ts$/,
				".js",
			),
		);
	await run(command, args, { cwd: packageRoot, maxBuffer: 64 * 1024 * 1024 });
}, 300_000);

afterAll(async () => {
	if (outdir) await rm(outdir, { recursive: true, force: true });
});

const staticallyLoaded = async (
	entryFiles: readonly string[],
): Promise<Map<string, string>> => {
	const packages = new Map<string, string>();
	const seen = new Set<string>();
	const queue = [...entryFiles];
	for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
		if (seen.has(file)) continue;
		seen.add(file);
		const source = await readFile(file, "utf8");
		for (const [, specifier = ""] of source.matchAll(STATIC_IMPORT)) {
			if (specifier.startsWith(".")) {
				queue.push(resolve(dirname(file), specifier));
			} else if (!packages.has(specifier)) {
				packages.set(specifier, file.slice(outdir.length + 1));
			}
		}
	}
	return packages;
};

describe("node build of @senly/core", () => {
	test("never loads viem, @solana/kit or @solana-program/token through a static import", async () => {
		const loaded = await staticallyLoaded(entries);
		const offenders = [...loaded].filter(([specifier]) =>
			LAZY_PEERS.some(
				(peer) => specifier === peer || specifier.startsWith(`${peer}/`),
			),
		);

		expect(loaded.has("@senly/shared")).toBe(true);
		expect(offenders).toEqual([]);
	});
});
