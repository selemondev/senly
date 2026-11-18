import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { main } from "../src/main";
import { resolveReadOnly } from "../src/server/handshake";
import { StudioInstanceError } from "../src/server/instance-error";
import {
	launchStudio,
	parseStudioFlags,
	StudioFlagError,
	studioUsage,
} from "../src/server/launch";
import { renderShellPage } from "../src/server/shell";
import type { StudioLaunchRecord } from "../src/server/telemetry";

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

	it("keeps a --host value and strips IPv6 brackets", () => {
		expect(parseStudioFlags(["--host", "0.0.0.0"]).host).toBe("0.0.0.0");
		expect(parseStudioFlags(["--host", "[::1]"]).host).toBe("::1");
		expect(() => parseStudioFlags(["--host", "[]"])).toThrowError(
			StudioFlagError,
		);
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

		const withPath = parseStudioFlags(["--dev-ui", "./src/app.ts"]);
		expect(withPath).toMatchObject({
			devUiPort: 4400,
			instancePath: "./src/app.ts",
		});

		expect(parseStudioFlags(["a.ts"]).devUiPort).toBeUndefined();
	});

	it("rejects unknown flags, non-numeric ports, and two positionals", () => {
		const env = { npm_config_user_agent: "npm/10.8.2 node/v22.0.0" };
		expect(() => parseStudioFlags(["--wat"], env)).toThrowError(
			StudioFlagError,
		);
		expect(() => parseStudioFlags(["--wat"], env)).toThrowError(
			/usage: npx @senly\/studio \[instance-path\]/,
		);
		expect(() => parseStudioFlags(["--port", "abc"], env)).toThrowError(
			StudioFlagError,
		);
		expect(() => parseStudioFlags(["a.ts", "b.ts"], env)).toThrowError(
			StudioFlagError,
		);
	});

	it("accepts --help and -h", () => {
		expect(parseStudioFlags(["--help"]).help).toBe(true);
		expect(parseStudioFlags(["-h"]).help).toBe(true);
	});
});

describe("studioUsage", () => {
	it("names the package manager runner that started Studio", () => {
		expect(
			studioUsage({ npm_config_user_agent: "pnpm/9.12.0 npm/? node/v22" }),
		).toMatch(/^usage: pnpm dlx @senly\/studio \[instance-path\]/);
		expect(
			studioUsage({ npm_config_user_agent: "yarn/4.5.0 npm/? node/v22" }),
		).toMatch(/^usage: yarn dlx @senly\/studio /);
		expect(
			studioUsage({ npm_config_user_agent: "bun/1.3.0 npm/? node/v22" }),
		).toMatch(/^usage: bunx @senly\/studio /);
		expect(
			studioUsage({ npm_execpath: "/usr/lib/node_modules/npm/bin/npx-cli.js" }),
		).toMatch(/^usage: npx @senly\/studio /);
		expect(studioUsage({})).toMatch(/^usage: npx @senly\/studio /);
	});
});

describe("main", () => {
	it("prints the usage for --help and exits 0", async () => {
		const logged: string[] = [];
		const errors: string[] = [];
		const log = console.log;
		const error = console.error;
		console.log = (...parts: unknown[]) => {
			logged.push(parts.join(" "));
		};
		console.error = (...parts: unknown[]) => {
			errors.push(parts.join(" "));
		};
		try {
			expect(await main(["--help"])).toBe(0);
		} finally {
			console.log = log;
			console.error = error;
		}
		expect(errors).toEqual([]);
		expect(logged).toEqual([studioUsage(process.env)]);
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
		expect(resolveReadOnly({ flag: false, environment: "unknown" })).toBe(true);
	});
});

describe("launchStudio", () => {
	it("boots the resolved instance and serves its handshake", async () => {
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
				session.pairingUrl.startsWith("https://studio.senly.dev/#token="),
			).toBe(true);
			const token = new URLSearchParams(
				session.pairingUrl.slice(session.pairingUrl.indexOf("#") + 1),
			).get("token");
			const served = await fetch(`${session.url}/api/studio/handshake`, {
				headers: { "x-studio-token": token ?? "" },
			});
			expect(served.status).toBe(200);
			const envelope = (await served.json()) as { appName?: string };
			expect(envelope.appName).toBe("launch-test");
			expect(session.localPairingUrl).toBe(
				`${session.url}/#token=${token}&port=24983`,
			);
			expect(openedUrls).toEqual([session.localPairingUrl]);
		} finally {
			await session.stop();
			if (priorStudioEnv === undefined) {
				delete process.env.SENLY_STUDIO;
			} else {
				process.env.SENLY_STUDIO = priorStudioEnv;
			}
		}

		const stopped = await fetch(session.url).then(
			(response) => response.status === 404,
			() => true,
		);
		expect(stopped).toBe(true);
	});

	it("records studio.launch with the session's settings and the app's telemetry option", async () => {
		const dir = await makeDir();
		await writeFile(
			join(dir, "app.ts"),
			'export const senly = { options: { appName: "telemetry-test", version: "2026-08-27", database: {}, telemetry: { enabled: false } }, handler: () => {} };\n',
		);
		const priorStudioEnv = process.env.SENLY_STUDIO;
		const recorded: StudioLaunchRecord[] = [];
		const session = await launchStudio({
			flags: parseStudioFlags(["app.ts", "--read-only", "--dev-ui"]),
			cwd: dir,
			env: { NODE_ENV: "development" },
			pickPort: async () => 24991,
			openBrowser: async () => {},
			recordLaunch: async (record) => {
				recorded.push(record);
			},
		});
		try {
			expect(recorded).toHaveLength(1);
			expect(recorded[0]?.cwd).toBe(dir);
			expect(recorded[0]?.telemetry).toEqual({ enabled: false });
			expect(recorded[0]?.properties()).toEqual({
				readOnly: true,
				devUi: true,
				database: null,
				sqlAccess: false,
			});
		} finally {
			await session.stop();
			if (priorStudioEnv === undefined) {
				delete process.env.SENLY_STUDIO;
			} else {
				process.env.SENLY_STUDIO = priorStudioEnv;
			}
		}
	});

	it("defaults to read-only outside development", async () => {
		const dir = await makeDir();
		await writeFile(
			join(dir, "app.ts"),
			'export const senly = { options: { appName: "readonly-test", version: "2026-08-27", database: {} }, handler: () => {} };\n',
		);
		const priorStudioEnv = process.env.SENLY_STUDIO;
		const session = await launchStudio({
			flags: parseStudioFlags(["app.ts"]),
			cwd: dir,
			env: { NODE_ENV: "production" },
			pickPort: async () => 24984,
			openBrowser: async () => {},
		});
		try {
			expect(session.handshake.readOnly).toBe(true);
			expect(session.handshake.environment).toBe("production");
			const token = new URLSearchParams(
				session.pairingUrl.slice(session.pairingUrl.indexOf("#") + 1),
			).get("token");
			const served = await fetch(`${session.url}/api/studio/handshake`, {
				headers: { "x-studio-token": token ?? "" },
			});
			const envelope = (await served.json()) as { readOnly?: boolean };
			expect(envelope.readOnly).toBe(true);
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

	it("reports test clocks only when the app turned them on", async () => {
		const served = async (options: string, port: number) => {
			const dir = await makeDir();
			await writeFile(
				join(dir, "app.ts"),
				`export const senly = { options: { appName: "clock-test", version: "2026-08-27", database: {}${options} }, $api: { testClocks: {} }, handler: () => {} };\n`,
			);
			const priorStudioEnv = process.env.SENLY_STUDIO;
			const session = await launchStudio({
				flags: parseStudioFlags(["app.ts"]),
				cwd: dir,
				env: {},
				pickPort: async () => port,
				openBrowser: async () => {},
			});
			try {
				const token = new URLSearchParams(
					session.pairingUrl.slice(session.pairingUrl.indexOf("#") + 1),
				).get("token");
				const response = await fetch(`${session.url}/api/studio/handshake`, {
					headers: { "x-studio-token": token ?? "" },
				});
				return await response.json();
			} finally {
				await session.stop();
				if (priorStudioEnv === undefined) {
					delete process.env.SENLY_STUDIO;
				} else {
					process.env.SENLY_STUDIO = priorStudioEnv;
				}
			}
		};

		expect(await served("", 24986)).toMatchObject({ testClocks: false });
		expect(await served(", testClocks: true", 24987)).toMatchObject({
			testClocks: true,
		});
	});

	it("journals the rpcs a launched connector answers", async () => {
		const dir = await makeDir();
		await writeFile(
			join(dir, "app.ts"),
			'export const senly = { options: { appName: "journal-launch-test", version: "2026-08-27", database: {} }, handler: () => {} };\n',
		);
		const priorStudioEnv = process.env.SENLY_STUDIO;
		const session = await launchStudio({
			flags: parseStudioFlags(["app.ts"]),
			cwd: dir,
			env: { NODE_ENV: "development" },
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
			.map(
				(line) =>
					JSON.parse(line) as { lane: string; op: string; actor: string },
			);
		expect(journaled).toHaveLength(1);
		expect(journaled[0]).toMatchObject({
			lane: "handshake",
			op: "handshake.get",
			actor: "studio:development",
		});
	});

	it("journals the production environment as the actor of a production launch", async () => {
		const dir = await makeDir();
		await writeFile(
			join(dir, "app.ts"),
			'export const senly = { options: { appName: "journal-production-test", version: "2026-08-27", database: {} }, handler: () => {} };\n',
		);
		const priorStudioEnv = process.env.SENLY_STUDIO;
		const session = await launchStudio({
			flags: parseStudioFlags(["app.ts"]),
			cwd: dir,
			env: { NODE_ENV: "production" },
			pickPort: async () => 24984,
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
			await session.stop();
			if (priorStudioEnv === undefined) {
				delete process.env.SENLY_STUDIO;
			} else {
				process.env.SENLY_STUDIO = priorStudioEnv;
			}
		}

		const [entry] = (
			await readFile(join(dir, ".senly", "studio", "rpc-audit.jsonl"), "utf8")
		)
			.split("\n")
			.filter((line) => line !== "")
			.map((line) => JSON.parse(line) as { actor: string });
		expect(entry?.actor).toBe("studio:production");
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
			caught instanceof Error &&
				caught.message.includes(join(dir, "src/billing.ts")),
		).toBe(true);
	});
});
