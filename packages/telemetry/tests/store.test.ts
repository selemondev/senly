import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
	getTelemetrySettingsPath,
	readTelemetrySettings,
	updateTelemetrySettings,
} from "../src/store.js";
import { useCleanTelemetryEnv } from "./support.js";

const env = useCleanTelemetryEnv();

describe("telemetry settings store", () => {
	it("lives at $XDG_CONFIG_HOME/senly/telemetry.json", async () => {
		expect(await getTelemetrySettingsPath()).toBe(
			join(env.dir, "senly", "telemetry.json"),
		);
	});

	it("reads an empty object when the file is missing", async () => {
		expect(await readTelemetrySettings()).toEqual({});
	});

	it("reads an empty object when the file is corrupt", async () => {
		mkdirSync(join(env.dir, "senly"));
		writeFileSync(join(env.dir, "senly", "telemetry.json"), "{not json");
		expect(await readTelemetrySettings()).toEqual({});
	});

	it("keeps only the valid fields of a hand-edited file", async () => {
		mkdirSync(join(env.dir, "senly"));
		writeFileSync(
			join(env.dir, "senly", "telemetry.json"),
			JSON.stringify({
				enabled: "no",
				anonymousId: "3f2b8c4e-9a1d-4e7f-8b6a-2c5d9e0f1a3b",
				projectSecret: "b".repeat(64),
				noticeShownAt: "soon",
			}),
		);
		expect(await readTelemetrySettings()).toEqual({
			anonymousId: "3f2b8c4e-9a1d-4e7f-8b6a-2c5d9e0f1a3b",
			projectSecret: "b".repeat(64),
		});
	});

	it("drops a malformed project secret", async () => {
		mkdirSync(join(env.dir, "senly"));
		writeFileSync(
			join(env.dir, "senly", "telemetry.json"),
			JSON.stringify({ projectSecret: "short" }),
		);
		expect(await readTelemetrySettings()).toEqual({});
	});

	it("merges an update into the stored file without adding ids", async () => {
		expect(await updateTelemetrySettings({ enabled: false })).toBe(true);
		expect(
			await updateTelemetrySettings({
				noticeShownAt: "2026-10-29T10:00:00.000Z",
			}),
		).toBe(true);
		const stored: unknown = JSON.parse(
			readFileSync(join(env.dir, "senly", "telemetry.json"), "utf8"),
		);
		expect(stored).toEqual({
			enabled: false,
			noticeShownAt: "2026-10-29T10:00:00.000Z",
		});
		expect(await readTelemetrySettings()).toEqual(stored);
	});

	it("returns false instead of throwing when the directory cannot be written", async () => {
		writeFileSync(join(env.dir, "blocker"), "");
		vi.stubEnv("XDG_CONFIG_HOME", join(env.dir, "blocker"));
		expect(await updateTelemetrySettings({ enabled: false })).toBe(false);
		expect(await readTelemetrySettings()).toEqual({});
	});

	it("falls back to ~/.config when XDG_CONFIG_HOME is unset", async () => {
		vi.stubEnv("XDG_CONFIG_HOME", undefined);
		expect(await getTelemetrySettingsPath()).toMatch(
			/[/\\]\.config[/\\]senly[/\\]telemetry\.json$/,
		);
	});

	it("touches no filesystem on Cloudflare Workers", async () => {
		await updateTelemetrySettings({ enabled: false });
		vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
		expect(await getTelemetrySettingsPath()).toBeNull();
		expect(await readTelemetrySettings()).toEqual({});
		expect(await updateTelemetrySettings({ enabled: true })).toBe(false);
	});

	it("persists on Node versions without process.getBuiltinModule", async () => {
		const own = Object.getOwnPropertyDescriptor(process, "getBuiltinModule");
		Object.defineProperty(process, "getBuiltinModule", {
			value: undefined,
			configurable: true,
			writable: true,
		});
		try {
			// A fresh module instance, so no built-ins were loaded before getBuiltinModule disappeared.
			vi.resetModules();
			const store = await import("../src/store.js");
			expect(await store.updateTelemetrySettings({ enabled: false })).toBe(
				true,
			);
			expect(
				JSON.parse(
					readFileSync(join(env.dir, "senly", "telemetry.json"), "utf8"),
				),
			).toMatchObject({ enabled: false });
		} finally {
			if (own) Object.defineProperty(process, "getBuiltinModule", own);
			else Reflect.deleteProperty(process, "getBuiltinModule");
		}
	});
});
