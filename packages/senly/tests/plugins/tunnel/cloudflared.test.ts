import { mkdirSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
	resolveCloudflaredBinary,
	startConnector,
} from "@/core/plugins/tunnel/cloudflared";

const sandbox = (): string =>
	join(
		tmpdir(),
		`senly-cloudflared-test-${process.pid}-${Math.random().toString(36).slice(2)}`,
	);

const writeStub = async (script: string): Promise<string> => {
	const dir = sandbox();
	await mkdir(dir, { recursive: true });
	const path = join(dir, "cloudflared-stub");
	await writeFile(path, script);
	await chmod(path, 0o755);
	return path;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("cloudflared connector", () => {
	let created: string[] = [];

	afterEach(async () => {
		await Promise.all(
			created.map((dir) =>
				rm(dir, { recursive: true, force: true }).catch(() => {}),
			),
		);
		created = [];
	});

	it("resolves an explicit env binary path", async () => {
		const path = await writeStub("#!/bin/sh\nexit 0\n");
		created.push(path);
		process.env.SENLY_TUNNEL_CLOUDFLARED_PATH = path;

		try {
			expect(await resolveCloudflaredBinary()).toBe(path);
		} finally {
			delete process.env.SENLY_TUNNEL_CLOUDFLARED_PATH;
		}
	});

	it("rejects a non-executable explicit path", async () => {
		const dir = sandbox();
		const path = join(dir, "missing");
		created.push(dir);
		process.env.SENLY_TUNNEL_CLOUDFLARED_PATH = path;

		try {
			await expect(resolveCloudflaredBinary()).rejects.toThrow(
				/not executable/,
			);
		} finally {
			delete process.env.SENLY_TUNNEL_CLOUDFLARED_PATH;
		}
	});

	it("resolves when the connector registers the tunnel", async () => {
		const binary = await writeStub(
			'#!/bin/sh\necho "some noise" >&2\nsleep 0.05\necho "2026-01-01 Registered tunnel connection" >&2\nsleep 30\n',
		);
		created.push(binary);

		const connector = startConnector({
			binary,
			token: "tok",
			origin: "http://localhost:3000",
			restart: false,
		});

		await connector.ready;
		await connector.stop();
	});

	it("rejects readiness when the child exits early", async () => {
		const binary = await writeStub('#!/bin/sh\necho "boom" >&2\nexit 1\n');
		created.push(binary);

		const connector = startConnector({
			binary,
			token: "tok",
			origin: "http://localhost:3000",
			restart: false,
		});

		await expect(connector.ready).rejects.toThrow(/exited before registering/);
		await connector.stop();
	});

	// The stub re-execs on the OS process clock, which fake timers can't drive, so a short real wait is needed.
	it("restarts the child after an unexpected exit", async () => {
		const dir = sandbox();
		mkdirSync(dir, { recursive: true });
		const binary = await writeStub(
			`#!/bin/sh\necho x >> ${dir}/runs\necho "Registered tunnel connection" >&2\n`,
		);
		created.push(dir);

		const connector = startConnector({
			binary,
			token: "tok",
			origin: "http://localhost:3000",
			logger: { info: () => {}, warn: () => {}, error: () => {} },
		});
		await connector.ready;
		await sleep(1_400);

		const runs = (await readFile(`${dir}/runs`, "utf8")).trim().split("\n");
		expect(runs.length).toBeGreaterThanOrEqual(2);

		await connector.stop();
	});

	it("stops the child gracefully", async () => {
		const binary = await writeStub(
			'#!/bin/sh\ntrap "exit 0" TERM\necho "Registered tunnel connection" >&2\nwhile :; do sleep 0.1; done\n',
		);
		created.push(binary);

		const connector = startConnector({
			binary,
			token: "tok",
			origin: "http://localhost:3000",
			restart: false,
		});
		await connector.ready;

		const started = Date.now();
		await connector.stop();
		expect(Date.now() - started).toBeLessThan(2_000);
	});

	// Without --url the connector has no ingress rule, so the public hostname never reaches the app.
	it("forwards tunnel traffic to the app origin", async () => {
		const dir = sandbox();
		mkdirSync(dir, { recursive: true });
		const binary = await writeStub(
			`#!/bin/sh\necho "$@" > ${dir}/args\necho "Registered tunnel connection" >&2\nsleep 30\n`,
		);
		created.push(dir);

		const connector = startConnector({
			binary,
			token: "tok",
			origin: "http://localhost:4000",
			restart: false,
		});
		await connector.ready;
		await connector.stop();

		expect((await readFile(`${dir}/args`, "utf8")).trim()).toBe(
			"tunnel --no-autoupdate --url http://localhost:4000 run --token tok",
		);
	});
});
