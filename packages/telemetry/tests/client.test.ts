import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import {
	TELEMETRY_NOTICE,
	TELEMETRY_TIMEOUT_MS,
	createTelemetry,
	markNoticeShown,
	setTelemetryEnabled,
	shouldShowNotice,
} from "../src/client.js";
import { resolveTelemetryConfig } from "../src/config.js";
import type { CliCommandProperties } from "../src/schema.js";
import { MAX_EVENTS_PER_BATCH, telemetryBatchSchema } from "../src/schema.js";
import { useCleanTelemetryEnv } from "./support.js";

const env = useCleanTelemetryEnv();

const REMOTE = "git@github.com:acme-secret/billing.git";

const command = (
	overrides: Partial<CliCommandProperties> = {},
): CliCommandProperties => ({
	command: "init",
	subcommand: null,
	flags: ["yes"],
	framework: "next",
	database: "postgres",
	redis: null,
	packageManager: "bun",
	agents: [],
	outcome: "success",
	errorCode: null,
	durationMs: 812,
	...overrides,
});

const settingsFile = () => join(env.dir, "senly", "telemetry.json");

const storedSettingsSchema = z
	.object({
		enabled: z.boolean().optional(),
		anonymousId: z.string().optional(),
		projectSecret: z.string().optional(),
		noticeShownAt: z.string().optional(),
	})
	.strict();

const storedSettings = () =>
	storedSettingsSchema.parse(JSON.parse(readFileSync(settingsFile(), "utf8")));

function project(): string {
	const root = join(env.dir, "project");
	mkdirSync(join(root, ".git"), { recursive: true });
	writeFileSync(
		join(root, ".git", "config"),
		`[remote "origin"]\n\turl = ${REMOTE}\n`,
	);
	return root;
}

function stubFetch(
	impl: (...args: Parameters<typeof fetch>) => Promise<Response>,
) {
	const spy = vi.fn(impl);
	vi.stubGlobal("fetch", spy);
	return spy;
}

const accepted = () =>
	stubFetch(async () => new Response(null, { status: 202 }));

const cli = (cwd?: string) =>
	createTelemetry({
		packageName: "@senly/cli",
		senlyVersion: "1.4.0",
		cwd: cwd ?? project(),
	});

function sentBody(spy: ReturnType<typeof stubFetch>): string {
	const parsed = z.string().safeParse(spy.mock.calls[0]?.[1]?.body);
	return parsed.success ? parsed.data : "";
}

describe("createTelemetry sending", () => {
	beforeEach(async () => {
		await markNoticeShown();
	});

	it("posts one JSON batch to the endpoint that the collector schema accepts", async () => {
		vi.stubEnv("SENLY_TELEMETRY_ENDPOINT", "https://collector.test/");
		const fetchSpy = accepted();
		const client = await cli();
		client.record("cli.command", command());
		client.record(
			"cli.command",
			command({
				command: "migrate",
				outcome: "failure",
				errorCode: "DB_UNREACHABLE",
			}),
		);
		await client.flush();

		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [url, init] = fetchSpy.mock.calls[0] ?? [];
		expect(url).toBe("https://collector.test/v1/events");
		expect(init?.method).toBe("POST");
		expect(new Headers(init?.headers).get("content-type")).toBe(
			"application/json",
		);
		const batch = telemetryBatchSchema.parse(JSON.parse(sentBody(fetchSpy)));
		expect(batch.events.map((event) => event.properties)).toMatchObject([
			{ command: "init" },
			{ command: "migrate", errorCode: "DB_UNREACHABLE" },
		]);
		expect(batch.events[0]).toMatchObject({
			event: "cli.command",
			packageName: "@senly/cli",
			senlyVersion: "1.4.0",
			projectId: expect.stringMatching(/^[0-9a-f]{64}$/),
		});
		expect(batch.events[0]?.sessionId).toBe(batch.events[1]?.sessionId);
	});

	it("never sends the remote, paths, hostname or user name", async () => {
		const fetchSpy = accepted();
		const cwd = project();
		const client = await cli(cwd);
		client.record("cli.command", command());
		await client.flush();
		const body = sentBody(fetchSpy);
		expect(body).not.toBe("");
		for (const secret of [
			REMOTE,
			"acme-secret",
			cwd,
			env.dir,
			hostname(),
			userInfo().username,
		]) {
			expect(body).not.toContain(secret);
		}
	});

	it("drops properties that fail validation", async () => {
		const fetchSpy = accepted();
		const client = await cli();
		client.record(
			"cli.command",
			command({ flags: ["--database-url=postgres://u:p@h/db"] }),
		);
		// SAFETY: Deliberately injects an undeclared key to verify runtime schema rejection in client.record.
		const invalidPayload = {
			...command(),
			email: "a@b.co",
		} as CliCommandProperties;
		client.record("cli.command", invalidPayload);
		await client.flush();
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("sends each recorded event once", async () => {
		const fetchSpy = accepted();
		const client = await cli();
		client.record("cli.command", command());
		await client.flush();
		await client.flush();
		expect(fetchSpy).toHaveBeenCalledTimes(1);
	});

	it("caps a batch at the collector's event limit", async () => {
		const fetchSpy = accepted();
		const client = await cli();
		for (let index = 0; index < MAX_EVENTS_PER_BATCH + 5; index++) {
			client.record("cli.command", command());
		}
		await client.flush();
		expect(JSON.parse(sentBody(fetchSpy)).events).toHaveLength(
			MAX_EVENTS_PER_BATCH,
		);
	});

	it("records nothing and sends nothing when disabled", async () => {
		vi.stubEnv("DO_NOT_TRACK", "1");
		const fetchSpy = accepted();
		const client = await cli();
		expect(client.enabled).toBe(false);
		client.record("cli.command", command());
		await client.flush();
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});

describe("createTelemetry debug", () => {
	beforeEach(async () => {
		await markNoticeShown();
	});

	it("prints the payload to stderr and does not send", async () => {
		const fetchSpy = accepted();
		const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
		const client = await createTelemetry({
			packageName: "@senly/cli",
			senlyVersion: "1.4.0",
			cwd: project(),
			debug: true,
		});
		client.record("cli.command", command({ command: "dev" }));
		await client.flush();
		expect(fetchSpy).not.toHaveBeenCalled();
		const printed = stderr.mock.calls.map((call) => String(call[0])).join("\n");
		expect(printed).toContain('"command": "dev"');
		expect(printed).toContain('"event": "cli.command"');
	});

	it("reports a dropped event on stderr", async () => {
		vi.stubEnv("SENLY_TELEMETRY_DEBUG", "1");
		const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
		(await cli()).record("cli.command", command({ command: "Not A Slug" }));
		expect(
			stderr.mock.calls.map((call) => String(call[0])).join("\n"),
		).toContain("dropped cli.command");
	});
});

describe("createTelemetry never throws or blocks", () => {
	beforeEach(async () => {
		await markNoticeShown();
	});

	it(
		"resolves within the timeout when fetch hangs",
		async () => {
			stubFetch(() => new Promise<Response>(() => {}));
			const client = await cli();
			client.record("cli.command", command());
			const started = performance.now();
			await client.flush();
			expect(performance.now() - started).toBeLessThan(
				TELEMETRY_TIMEOUT_MS + 500,
			);
			expect(TELEMETRY_TIMEOUT_MS).toBe(1500);
		},
		TELEMETRY_TIMEOUT_MS + 2000,
	);

	it("resolves when fetch rejects", async () => {
		const fetchSpy = stubFetch(async () => {
			throw new TypeError("fetch failed");
		});
		const client = await cli();
		client.record("cli.command", command());
		await expect(client.flush()).resolves.toBeUndefined();
		expect(fetchSpy).toHaveBeenCalledTimes(1);
	});

	it("makes no second request after a 429 answer, even across later flushes", async () => {
		const fetchSpy = stubFetch(async () => new Response(null, { status: 429 }));
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const client = await cli();
		client.record("cli.command", command());
		await expect(client.flush()).resolves.toBeUndefined();
		await client.flush();
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(stderr).not.toHaveBeenCalled();
		stderr.mockRestore();
	});

	it("resolves when fetch throws synchronously", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(() => {
				throw new Error("boom");
			}),
		);
		const client = await cli();
		client.record("cli.command", command());
		await expect(client.flush()).resolves.toBeUndefined();
	});

	it("is a no-op when fetch is missing", async () => {
		vi.stubGlobal("fetch", undefined);
		const client = await cli();
		client.record("cli.command", command());
		await expect(client.flush()).resolves.toBeUndefined();
	});

	it("ignores an unknown event name from untyped callers", async () => {
		const fetchSpy = accepted();
		const client = await cli();
		const badProps = (
			value: CliCommandProperties | null,
		): CliCommandProperties => {
			// SAFETY: Deliberately passes null to exercise client.record's runtime guard for untyped callers.
			return value as CliCommandProperties;
		};
		const badEvent = (name: string): "cli.command" => {
			// SAFETY: Deliberately passes an unknown event name to exercise client.record's runtime guard.
			return name as "cli.command";
		};
		expect(() =>
			client.record(badEvent("cli.unknown"), badProps(null)),
		).not.toThrow();
		await client.flush();
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});

describe("first-run notice and user setting", () => {
	it("shows the notice until it is marked shown", async () => {
		expect(await shouldShowNotice()).toBe(true);
		expect(await markNoticeShown()).toBe(true);
		expect(await shouldShowNotice()).toBe(false);
	});

	it("does not show the notice when telemetry is off", async () => {
		vi.stubEnv("DO_NOT_TRACK", "1");
		expect(await shouldShowNotice()).toBe(false);
	});

	it("stores the user's choice for resolveTelemetryConfig", async () => {
		expect(await setTelemetryEnabled(false)).toBe(true);
		expect(await resolveTelemetryConfig()).toMatchObject({
			enabled: false,
			reason: "user-disabled",
		});
		expect(await setTelemetryEnabled(true)).toBe(true);
		expect(await resolveTelemetryConfig()).toMatchObject({
			enabled: true,
			reason: "default",
		});
	});

	it("creates no anonymous id or secret while telemetry is off", async () => {
		accepted();
		expect(await setTelemetryEnabled(false)).toBe(true);
		await shouldShowNotice();
		await resolveTelemetryConfig();
		const client = await cli();
		client.record("cli.command", command());
		await client.flush();
		expect(storedSettings()).toEqual({ enabled: false });
	});

	it("creates the anonymous id and secret only when an event is sent", async () => {
		accepted();
		await markNoticeShown();
		const client = await cli();
		await client.flush();
		expect(storedSettings()).toEqual({ noticeShownAt: expect.any(String) });
		client.record("cli.command", command());
		await client.flush();
		expect(storedSettings()).toEqual({
			noticeShownAt: expect.any(String),
			anonymousId: expect.stringMatching(/^[0-9a-f-]{36}$/),
			projectSecret: expect.stringMatching(/^[0-9a-f]{64}$/),
		});
	});

	it("sends nothing before the notice is shown", async () => {
		const spy = accepted();
		const client = await cli();
		client.record("cli.command", command());
		await client.flush();
		expect(client.enabled).toBe(false);
		expect(spy).not.toHaveBeenCalled();
		expect(await shouldShowNotice()).toBe(true);
	});

	it("prints the notice once through the notice option and sends from the next run", async () => {
		const spy = accepted();
		const printed: string[] = [];
		const studio = () =>
			createTelemetry({
				packageName: "@senly/studio",
				senlyVersion: "1.4.0",
				notice: (notice) => printed.push(notice),
			});
		const first = await studio();
		first.record("studio.launch", {
			readOnly: false,
			devUi: false,
			database: null,
			sqlAccess: false,
		});
		await first.flush();
		expect(spy).not.toHaveBeenCalled();
		const second = await studio();
		second.record("studio.launch", {
			readOnly: false,
			devUi: false,
			database: null,
			sqlAccess: false,
		});
		await second.flush();
		expect(printed).toEqual([TELEMETRY_NOTICE]);
		expect(spy).toHaveBeenCalledTimes(1);
	});
});
