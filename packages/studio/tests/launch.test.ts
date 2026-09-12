import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { StudioInstanceError } from "../src/server/instance";
import {
	launchStudio,
	parseStudioFlags,
	resolveReadOnly,
	StudioFlagError,
} from "../src/server/launch";
import { renderShellPage } from "../src/server/shell";

const sandboxes: string[] = [];

const makeDir = async (): Promise<string> => {
	const dir = join(
		tmpdir(),
		`senly-studio-launch-${process.pid}-${Math.random().toString(36).slice(2)}`,
	);
	await mkdir(dir, { recursive: true });
	sandboxes.push(dir);
	return dir;
};

afterEach(async () => {
	await Promise.all(
		sandboxes
			.splice(0)
			.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})),
	);
});

describe("parseStudioFlags", () => {
	it("parses a positional instance path plus flags", () => {
		const flags = parseStudioFlags([
			"./src/app.ts",
			"--port",
			"4990",
			"--read-only",
			"--no-open",
		]);
		expect(flags).toEqual({
			instancePath: "./src/app.ts",
			port: 4990,
			host: undefined,
			open: false,
			readOnly: true,
		});
	});

	it("treats --instance like a positional and lets the positional win", () => {
		expect(parseStudioFlags(["--instance", "x.ts"]).instancePath).toBe("x.ts");
		expect(
			parseStudioFlags(["positional.ts", "--instance", "flag.ts"]).instancePath,
		).toBe("positional.ts");
	});

	it("takes an optional --dev-ui port without swallowing the instance path", () => {
		expect(parseStudioFlags(["--dev-ui"]).devUiPort).toBe(4400);
		expect(parseStudioFlags(["--dev-ui", "5173"]).devUiPort).toBe(5173);

		// The path must survive: a non-numeric neighbour is not a port.
		const withPath = parseStudioFlags(["--dev-ui", "./src/app.ts"]);
		expect(withPath).toMatchObject({
			devUiPort: 4400,
			instancePath: "./src/app.ts",
		});

		expect(parseStudioFlags(["a.ts"]).devUiPort).toBeUndefined();
	});

	it("rejects unknown flags, non-numeric ports, and two positionals", () => {
		expect(() => parseStudioFlags(["--wat"])).toThrowError(StudioFlagError);
		expect(() => parseStudioFlags(["--wat"])).toThrowError(
			/usage: senly-studio \[instance-path\]/,
		);
		expect(() => parseStudioFlags(["--port", "abc"])).toThrowError(
			StudioFlagError,
		);
		expect(() => parseStudioFlags(["a.ts", "b.ts"])).toThrowError(
			StudioFlagError,
		);
	});
});

describe("resolveReadOnly", () => {
	it("honours an explicit --read-only even in development", () => {
		expect(resolveReadOnly({ flag: true, environment: "development" })).toBe(
			true,
		);
	});

	it("leaves development writable when the flag is absent", () => {
		expect(resolveReadOnly({ flag: false, environment: "development" })).toBe(
			false,
		);
	});

	it("is read-only in production without the flag", () => {
		expect(resolveReadOnly({ flag: false, environment: "production" })).toBe(
			true,
		);
	});

	it("is read-only in test without the flag", () => {
		expect(resolveReadOnly({ flag: false, environment: "test" })).toBe(true);
	});

	it("is read-only when the environment cannot be classified", () => {
		// NODE_ENV=staging must not read as development: an environment we
		// cannot name is not one we hand writes to.
		expect(resolveReadOnly({ flag: false, environment: "unknown" })).toBe(true);
	});
});

describe("launchStudio", () => {
	it("boots the resolved instance and serves its handshake", async () => {
		// 24983 sits outside the 4983-4993 studio range, where the connector
		// tests bind in parallel test files, and below the OS ephemeral range,
		// so no other socket can hold it.
		const dir = await makeDir();
		await writeFile(
			join(dir, "app.ts"),
			'export const senly = { options: { appName: "launch-test", version: "2026-08-27", database: {} }, handler: () => {} };\n',
		);
		const env: NodeJS.ProcessEnv = {};
		const priorStudioEnv = process.env.SENLY_STUDIO;
		const openedUrls: string[] = [];
		const session = await launchStudio({
			flags: parseStudioFlags(["app.ts"]),
			cwd: dir,
			env,
			pickPort: async () => 24983,
			openBrowser: async (url) => {
				openedUrls.push(url);
			},
		});
		try {
			expect(env.SENLY_STUDIO).toBe("1");
			expect(process.env.SENLY_STUDIO).toBe("1");
			expect(session.handshake.appName).toBe("launch-test");
			expect(
				session.pairingUrl.startsWith("https://studio.senly.app/#token="),
			).toBe(true);
			// `/` now serves the shell bundle when one is built, so the served
			// instance identity is read where this case is named for it: the
			// handshake lane, reached with the token from the pairing url.
			const token = new URLSearchParams(
				session.pairingUrl.slice(session.pairingUrl.indexOf("#") + 1),
			).get("token");
			const served = await fetch(`${session.url}/api/studio/handshake`, {
				headers: { "x-studio-token": token ?? "" },
			});
			expect(served.status).toBe(200);
			// SAFETY: the connector answers the handshake envelope.
			const envelope = (await served.json()) as { appName?: string };
			expect(envelope.appName).toBe("launch-test");
			expect(openedUrls).toEqual([session.url]);
		} finally {
			await session.stop();
			if (priorStudioEnv === undefined) {
				delete process.env.SENLY_STUDIO;
			} else {
				process.env.SENLY_STUDIO = priorStudioEnv;
			}
		}

		// The connector is gone: the next fetch either refuses or 404s.
		const stopped = await fetch(session.url).then(
			(response) => response.status === 404,
			() => true,
		);
		expect(stopped).toBe(true);
	});

	it("defaults to read-only outside development", async () => {
		// 24984 sits outside the 4983-4993 studio range, like its neighbour
		// above, so no sibling suite can hold it.
		const dir = await makeDir();
		await writeFile(
			join(dir, "app.ts"),
			'export const senly = { options: { appName: "readonly-test", version: "2026-08-27", database: {} }, handler: () => {} };\n',
		);
		const priorStudioEnv = process.env.SENLY_STUDIO;
		const session = await launchStudio({
			// No --read-only anywhere on the command line.
			flags: parseStudioFlags(["app.ts"]),
			cwd: dir,
			env: { NODE_ENV: "production" },
			pickPort: async () => 24984,
			openBrowser: async () => {},
		});
		try {
			expect(session.handshake.readOnly).toBe(true);
			expect(session.handshake.environment).toBe("production");
			// The value the connector hands the shell over the wire is the
			// resolved one, not the raw flag.
			const token = new URLSearchParams(
				session.pairingUrl.slice(session.pairingUrl.indexOf("#") + 1),
			).get("token");
			const served = await fetch(`${session.url}/api/studio/handshake`, {
				headers: { "x-studio-token": token ?? "" },
			});
			// SAFETY: the connector answers the handshake envelope.
			const envelope = (await served.json()) as { readOnly?: boolean };
			expect(envelope.readOnly).toBe(true);
			// The banner reads off the same value. It is rendered here rather
			// than fetched from `/`, which serves the built SPA whenever
			// `ui/dist` exists — the same reason shell-bundle.test.ts:5-9
			// drives both bundle states from fixtures.
			expect(renderShellPage(session.handshake)).toContain("READ-ONLY");
		} finally {
			await session.stop();
			if (priorStudioEnv === undefined) {
				delete process.env.SENLY_STUDIO;
			} else {
				process.env.SENLY_STUDIO = priorStudioEnv;
			}
		}
	});

	it("journals the rpcs a launched connector answers", async () => {
		// 24985: outside the 4983-4993 studio range, like its neighbours.
		const dir = await makeDir();
		await writeFile(
			join(dir, "app.ts"),
			'export const senly = { options: { appName: "journal-launch-test", version: "2026-08-27", database: {} }, handler: () => {} };\n',
		);
		const priorStudioEnv = process.env.SENLY_STUDIO;
		const session = await launchStudio({
			flags: parseStudioFlags(["app.ts"]),
			cwd: dir,
			env: {},
			pickPort: async () => 24985,
			openBrowser: async () => {},
		});
		const token = new URLSearchParams(
			session.pairingUrl.slice(session.pairingUrl.indexOf("#") + 1),
		).get("token");
		try {
			const served = await fetch(`${session.url}/api/studio/handshake`, {
				headers: { "x-studio-token": token ?? "" },
			});
			expect(served.status).toBe(200);
		} finally {
			// `stop` flushes the journal, so the file is complete after it.
			await session.stop();
			if (priorStudioEnv === undefined) {
				delete process.env.SENLY_STUDIO;
			} else {
				process.env.SENLY_STUDIO = priorStudioEnv;
			}
		}

		const journaled = (
			await readFile(join(dir, ".senly", "studio", "rpc-audit.jsonl"), "utf8")
		)
			.split("\n")
			.filter((line) => line !== "")
			// SAFETY: the journal writes one entry per line.
			.map(
				(line) =>
					JSON.parse(line) as { lane: string; op: string; actor: string },
			);
		expect(journaled).toHaveLength(1);
		expect(journaled[0]).toMatchObject({
			lane: "handshake",
			op: "handshake.get",
			actor: "studio:dev",
		});
	});

	it("rejects with the instance error when no module resolves", async () => {
		const dir = await makeDir();
		let caught: unknown;
		try {
			await launchStudio({
				flags: parseStudioFlags([]),
				cwd: dir,
				env: {},
				pickPort: async () => 4983,
				openBrowser: async () => {},
			});
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(StudioInstanceError);
		expect(
			caught instanceof Error && caught.message.includes("./src/senly.ts"),
		).toBe(true);
	});
});
