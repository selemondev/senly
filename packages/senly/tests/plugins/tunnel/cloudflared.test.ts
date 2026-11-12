import { mkdirSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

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

	it("forwards tunnel traffic to the app origin", async () => {
		const dir = sandbox();
		mkdirSync(dir, { recursive: true });
		const binary = await writeStub(
			`#!/bin/sh\necho "$@ $TUNNEL_TOKEN" > ${dir}/args\necho "Registered tunnel connection" >&2\nsleep 30\n`,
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
			"tunnel --no-autoupdate --url http://localhost:4000 run tok",
		);
	});

	it("settles ready as stopped when stopped before the child registers", async () => {
		const binary = await writeStub(
			'#!/bin/sh\ntrap "exit 0" TERM\nwhile :; do sleep 0.1; done\n',
		);
		created.push(binary);
		const errors: string[] = [];

		const connector = startConnector({
			binary,
			token: "tok",
			origin: "http://localhost:3000",
			logger: {
				info: () => {},
				warn: () => {},
				error: (message) => errors.push(message),
			},
		});
		await sleep(100);
		await connector.stop();

		await expect(connector.ready).resolves.toBe("stopped");
		expect(errors).toEqual([]);
	});

	it("reports a dropped connection and the reconnect", async () => {
		const dir = sandbox();
		mkdirSync(dir, { recursive: true });
		created.push(dir);
		const binary = await writeStub(
			`#!/bin/sh\necho x >> ${dir}/runs\necho "Registered tunnel connection" >&2\nif [ "$(wc -l < ${dir}/runs)" -lt 2 ]; then exit 1; fi\ntrap "exit 0" TERM\nwhile :; do sleep 0.1; done\n`,
		);
		const drops: number[] = [];
		let connections = 0;

		const connector = startConnector({
			binary,
			token: "tok",
			origin: "http://localhost:3000",
			logger: { info: () => {}, warn: () => {}, error: () => {} },
			onDisconnected: (retryInMs) => drops.push(retryInMs),
			onConnected: () => {
				connections += 1;
			},
		});
		await expect(connector.ready).resolves.toBe("connected");
		await vi.waitFor(() => expect(connections).toBe(2), { timeout: 3_000 });
		await connector.stop();

		expect(drops).toEqual([1_000]);
	});

	it("logs a restarted child that exits before registering without an unhandled rejection", async () => {
		const dir = sandbox();
		mkdirSync(dir, { recursive: true });
		created.push(dir);
		const binary = await writeStub(
			`#!/bin/sh\necho x >> ${dir}/runs\nif [ "$(wc -l < ${dir}/runs)" -lt 2 ]; then echo "Registered tunnel connection" >&2; fi\nexit 1\n`,
		);
		const rejections: unknown[] = [];
		const onRejection = (reason: unknown) => rejections.push(reason);
		process.on("unhandledRejection", onRejection);
		const errors: string[] = [];
		let connections = 0;

		try {
			const connector = startConnector({
				binary,
				token: "tok",
				origin: "http://localhost:3000",
				logger: {
					info: () => {},
					warn: () => {},
					error: (message) => errors.push(message),
				},
				onConnected: () => {
					connections += 1;
				},
			});
			await connector.ready;
			await vi.waitFor(
				async () =>
					expect(
						(await readFile(`${dir}/runs`, "utf8")).trim().split("\n").length,
					).toBeGreaterThanOrEqual(2),
				{ timeout: 3_000 },
			);
			await sleep(200);
			await connector.stop();
		} finally {
			process.off("unhandledRejection", onRejection);
		}

		expect(rejections).toEqual([]);
		expect(errors).toEqual([]);
		expect(connections).toBe(1);
	});

	it("reports a restarted child that never registers through onFailed", async () => {
		const dir = sandbox();
		mkdirSync(dir, { recursive: true });
		created.push(dir);
		const binary = await writeStub(
			`#!/bin/sh\necho x >> ${dir}/runs\nif [ "$(wc -l < ${dir}/runs)" -lt 2 ]; then echo "Registered tunnel connection" >&2; exit 1; fi\ntrap "exit 0" TERM\nwhile :; do sleep 0.1; done\n`,
		);
		const failures: string[] = [];

		const connector = startConnector({
			binary,
			token: "tok",
			origin: "http://localhost:3000",
			readyTimeoutMs: 1_500,
			logger: { info: () => {}, warn: () => {}, error: () => {} },
			onFailed: (message) => failures.push(message),
		});
		try {
			await expect(connector.ready).resolves.toBe("connected");
			await vi.waitFor(() => expect(failures).toHaveLength(1), {
				timeout: 6_000,
			});
			expect(failures[0]).toMatch(
				/did not register a tunnel connection within 1500ms/,
			);
		} finally {
			await connector.stop();
		}
	}, 10_000);

	it("reports a connection that registers after the readiness timeout", async () => {
		const binary = await writeStub(
			'#!/bin/sh\ntrap "exit 0" TERM\nsleep 1\necho "Registered tunnel connection" >&2\nwhile :; do sleep 0.1; done\n',
		);
		created.push(binary);
		let connections = 0;

		const connector = startConnector({
			binary,
			token: "tok",
			origin: "http://localhost:3000",
			restart: false,
			readyTimeoutMs: 200,
			logger: { info: () => {}, warn: () => {}, error: () => {} },
			onConnected: () => {
				connections += 1;
			},
		});
		try {
			await expect(connector.ready).rejects.toThrow(
				/did not register a tunnel connection within 200ms/,
			);
			await vi.waitFor(() => expect(connections).toBe(1), { timeout: 5_000 });
		} finally {
			await connector.stop();
		}
	}, 10_000);
});
