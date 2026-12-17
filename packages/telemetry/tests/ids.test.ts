import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
	getSessionId,
	resolveAnonymousId,
	resolveProjectId,
} from "../src/ids.js";
import {
	getTelemetrySettingsPath,
	updateTelemetrySettings,
} from "../src/store.js";
import { useCleanTelemetryEnv } from "./support.js";

const UUID_V4 =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

const env = useCleanTelemetryEnv();

function makeRepo(name: string, remote?: string): string {
	const root = join(env.dir, name);
	mkdirSync(join(root, ".git"), { recursive: true });
	const origin = remote
		? `[remote "origin"]\n\turl = ${remote}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
		: "";
	writeFileSync(
		join(root, ".git", "config"),
		`[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://github.com/other/thing.git\n${origin}`,
	);
	return root;
}

describe("resolveAnonymousId", () => {
	it("creates a v4 id and a project secret once and persists both", async () => {
		const first = await resolveAnonymousId();
		expect(first).toMatch(UUID_V4);
		expect(await resolveAnonymousId()).toBe(first);
		const file = (await getTelemetrySettingsPath()) ?? "";
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
			anonymousId: first,
			projectSecret: expect.stringMatching(SHA256_HEX),
		});
	});

	it("reuses the stored id", async () => {
		await updateTelemetrySettings({
			anonymousId: "3f2b8c4e-9a1d-4e7f-8b6a-2c5d9e0f1a3b",
		});
		expect(await resolveAnonymousId()).toBe(
			"3f2b8c4e-9a1d-4e7f-8b6a-2c5d9e0f1a3b",
		);
	});

	it("uses SENLY_TELEMETRY_ID over the stored id", async () => {
		await updateTelemetrySettings({
			anonymousId: "3f2b8c4e-9a1d-4e7f-8b6a-2c5d9e0f1a3b",
		});
		vi.stubEnv("SENLY_TELEMETRY_ID", "7C9E6679-7425-40DE-944B-E07FC1F90AE7");
		expect(await resolveAnonymousId()).toBe(
			"7c9e6679-7425-40de-944b-e07fc1f90ae7",
		);
	});

	it("ignores a SENLY_TELEMETRY_ID that is not a uuid", async () => {
		await updateTelemetrySettings({
			anonymousId: "3f2b8c4e-9a1d-4e7f-8b6a-2c5d9e0f1a3b",
		});
		vi.stubEnv("SENLY_TELEMETRY_ID", "ci-runner@acme.co");
		expect(await resolveAnonymousId()).toBe(
			"3f2b8c4e-9a1d-4e7f-8b6a-2c5d9e0f1a3b",
		);
	});

	it("keeps one id for the process when the settings file cannot be written", async () => {
		writeFileSync(join(env.dir, "blocker"), "");
		vi.stubEnv("XDG_CONFIG_HOME", join(env.dir, "blocker"));
		const first = await resolveAnonymousId();
		expect(first).toMatch(UUID_V4);
		expect(await resolveAnonymousId()).toBe(first);
	});
});

describe("getSessionId", () => {
	it("is one v4 id for the whole process", () => {
		expect(getSessionId()).toMatch(UUID_V4);
		expect(getSessionId()).toBe(getSessionId());
	});
});

describe("resolveProjectId", () => {
	it("hashes the origin remote and never returns the raw URL", async () => {
		const remote = "https://github.com/acme/billing-app.git";
		const id = await resolveProjectId(makeRepo("app", remote));
		expect(id).toMatch(SHA256_HEX);
		expect(id).not.toContain("acme");
		expect(id).not.toBe(remote);
	});

	it("gives one remote different ids on machines with different secrets", async () => {
		const root = makeRepo("app", "https://github.com/acme/app.git");
		await updateTelemetrySettings({ projectSecret: "a".repeat(64) });
		const first = await resolveProjectId(root);
		expect(await resolveProjectId(root)).toBe(first);
		await updateTelemetrySettings({ projectSecret: "c".repeat(64) });
		expect(await resolveProjectId(root)).not.toBe(first);
	});

	it("keys the id with the stored secret, not a public salt", async () => {
		const root = makeRepo("app", "https://github.com/acme/app.git");
		await resolveProjectId(root);
		const file = (await getTelemetrySettingsPath()) ?? "";
		expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
			projectSecret: expect.stringMatching(SHA256_HEX),
		});
	});

	it("gives the same id for the HTTPS, SSH and credentialed forms of one remote", async () => {
		const https = await resolveProjectId(
			makeRepo("a", "https://github.com/acme/app.git"),
		);
		const ssh = await resolveProjectId(
			makeRepo("b", "git@github.com:acme/app.git"),
		);
		const withToken = await resolveProjectId(
			makeRepo("c", "https://x-access-token:secret@github.com/Acme/app"),
		);
		expect(ssh).toBe(https);
		expect(withToken).toBe(https);
	});

	it("gives different ids for different remotes", async () => {
		const first = await resolveProjectId(
			makeRepo("a", "https://github.com/acme/app.git"),
		);
		const second = await resolveProjectId(
			makeRepo("b", "https://github.com/acme/site.git"),
		);
		expect(first).not.toBe(second);
	});

	it("finds the repository from a nested directory", async () => {
		const root = makeRepo("app", "https://github.com/acme/app.git");
		mkdirSync(join(root, "src", "lib"), { recursive: true });
		expect(await resolveProjectId(join(root, "src", "lib"))).toBe(
			await resolveProjectId(root),
		);
	});

	it("follows a .git file to the worktree's shared config", async () => {
		const main = makeRepo("main", "https://github.com/acme/app.git");
		const gitdir = join(main, ".git", "worktrees", "feature");
		mkdirSync(gitdir, { recursive: true });
		writeFileSync(join(gitdir, "commondir"), "../..\n");
		const worktree = join(env.dir, "feature");
		mkdirSync(worktree);
		writeFileSync(join(worktree, ".git"), `gitdir: ${gitdir}\n`);
		expect(await resolveProjectId(worktree)).toBe(await resolveProjectId(main));
	});

	it("falls back to a hash of the package.json name", async () => {
		const root = makeRepo("app");
		writeFileSync(
			join(root, "package.json"),
			JSON.stringify({ name: "@acme/billing" }),
		);
		const id = await resolveProjectId(root);
		expect(id).toMatch(SHA256_HEX);
		expect(id).not.toContain("acme");
	});

	it("is null without a remote or package name, and creates no secret", async () => {
		const root = join(env.dir, "empty");
		mkdirSync(root);
		writeFileSync(join(root, "package.json"), "{}");
		expect(await resolveProjectId(root)).toBeNull();
		expect(existsSync(join(env.dir, "senly"))).toBe(false);
	});

	it("is null on Cloudflare Workers", async () => {
		const root = makeRepo("app", "https://github.com/acme/app.git");
		vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
		expect(await resolveProjectId(root)).toBeNull();
	});
});
