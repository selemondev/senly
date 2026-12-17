import { availableParallelism } from "node:os";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "../..");
const importFirst = join(import.meta.dirname, "import-first.ts");
const MARKER = "senly-import-first:";
const MODULE_TIMEOUT_MS = 60_000;

const CORE_PACKAGES = [
	"senly",
	"billing-core",
	"email",
	"errors",
	"logger",
	"machines",
	"redis",
	"schema",
	"shared",
	"std-env",
	"telemetry",
	"webhooks",
];

const shardMatch = /^(\d+)\/(\d+)$/.exec(
	process.env.MODULE_LOAD_SHARD ?? "1/1",
);
const shard = Number(shardMatch?.[1]);
const shardCount = Number(shardMatch?.[2]);
if (!(shard >= 1 && shard <= shardCount)) {
	throw new Error("MODULE_LOAD_SHARD must look like 2/6.");
}

const allModules = CORE_PACKAGES.flatMap((name) =>
	[
		...new Bun.Glob("src/**/*.ts").scanSync({
			cwd: join(repoRoot, "packages", name),
			absolute: true,
		}),
	].filter((file) => !/\.(d|test|spec)\.ts$/.test(file)),
).sort();

const modules = allModules.filter(
	(_, index) => index % shardCount === shard - 1,
);

const childEnv = {
	PATH: process.env.PATH ?? "",
	HOME: process.env.HOME ?? "",
	TMPDIR: process.env.TMPDIR ?? "/tmp",
};

const loadFirst = async (file: string): Promise<string | null> => {
	const child = Bun.spawn([process.execPath, importFirst, file], {
		cwd: repoRoot,
		env: childEnv,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		timeout: MODULE_TIMEOUT_MS,
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	const reportAt = stdout.lastIndexOf(`\n${MARKER}`);
	if (reportAt === -1) {
		const tail = stderr.trim().split("\n").slice(-5).join("\n");
		return `exited with ${child.signalCode ?? exitCode} before the import finished\n${tail}`;
	}
	const report = stdout.slice(reportAt + MARKER.length + 1).trim();
	return report === "loaded" ? null : report.replace(/^failed\n/, "");
};

const loadEach = async (files: string[]): Promise<string[]> => {
	const pending = [...files];
	const findings: string[] = [];
	const worker = async () => {
		for (
			let file = pending.shift();
			file !== undefined;
			file = pending.shift()
		) {
			const error = await loadFirst(file);
			if (error !== null)
				findings.push(`${relative(repoRoot, file)}: ${error}`);
		}
	};
	await Promise.all(Array.from({ length: availableParallelism() }, worker));
	return findings.sort();
};

describe("module load order", () => {
	it(`loads every core module as the first import of a fresh process (shard ${shard}/${shardCount})`, async () => {
		expect(allModules.length).toBeGreaterThan(1000);
		expect(await loadEach(modules)).toEqual([]);
	}, 600_000);
});
