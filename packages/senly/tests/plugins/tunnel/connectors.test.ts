import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runningConnectors } from "@/core/plugins/tunnel/connectors";

const TUNNEL_DIR = resolve(__dirname, "../../../src/plugins/tunnel");

const isAlive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

const sandboxes: string[] = [];

const startApp = async () => {
	const dir = join(
		tmpdir(),
		`senly-connectors-${process.pid}-${Math.random().toString(36).slice(2)}`,
	);
	await mkdir(dir, { recursive: true });
	sandboxes.push(dir);
	const binary = join(dir, "cloudflared-stub");
	await writeFile(
		binary,
		`#!/bin/sh\necho $$ > ${dir}/pid\ntrap "exit 0" TERM\necho "Registered tunnel connection" >&2\ni=0\nwhile [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done\n`,
	);
	await chmod(binary, 0o755);
	const script = join(dir, "app.ts");
	await writeFile(
		script,
		[
			`import { startConnector } from ${JSON.stringify(join(TUNNEL_DIR, "cloudflared.ts"))};`,
			`import { runningConnectors } from ${JSON.stringify(join(TUNNEL_DIR, "connectors.ts"))};`,
			`const connector = startConnector({ binary: ${JSON.stringify(binary)}, token: "tok", origin: "http://localhost:3000", restart: false });`,
			`runningConnectors().set("t1", connector);`,
			`await connector.ready;`,
			`console.log("ready");`,
			`setInterval(() => {}, 1_000);`,
		].join("\n"),
	);
	const app = spawn("bun", [script], { stdio: ["ignore", "pipe", "inherit"] });
	const { promise: exited, resolve: markExited } =
		Promise.withResolvers<NodeJS.Signals | null>();
	app.on("exit", (_code, signal) => markExited(signal));
	const { promise: ready, resolve: markReady } = Promise.withResolvers<void>();
	app.stdout?.on("data", (chunk) => {
		if (String(chunk).includes("ready")) markReady();
	});
	await ready;
	const childPid = Number((await readFile(join(dir, "pid"), "utf8")).trim());
	return { app, exited, childPid };
};

describe("running connectors", () => {
	afterEach(async () => {
		await Promise.all(
			sandboxes
				.splice(0)
				.map((dir) =>
					rm(dir, { recursive: true, force: true }).catch(() => {}),
				),
		);
	});

	it.each(["SIGTERM", "SIGINT"] as const)(
		"stops cloudflared when the app gets %s and still lets the app exit",
		async (signal) => {
			const { app, exited, childPid } = await startApp();
			expect(isAlive(childPid)).toBe(true);

			app.kill(signal);

			expect(await exited).toBe(signal);
			await vi.waitFor(() => expect(isAlive(childPid)).toBe(false), {
				timeout: 3_000,
			});
		},
	);

	it("registers its signal and exit handlers once per process", () => {
		runningConnectors();
		const counts = () =>
			(["exit", "SIGTERM", "SIGINT", "SIGHUP"] as const).map((event) =>
				process.listenerCount(event),
			);
		const before = counts();

		runningConnectors();
		runningConnectors();

		expect(counts()).toEqual(before);
	});
});
