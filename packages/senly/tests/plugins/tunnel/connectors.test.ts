import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runningRelays } from "@/core/plugins/tunnel/connectors";

const TUNNEL_DIR = resolve(__dirname, "../../../src/plugins/tunnel");

const sandboxes: string[] = [];

const startApp = async () => {
	const dir = join(
		tmpdir(),
		`senly-relays-${process.pid}-${Math.random().toString(36).slice(2)}`,
	);
	await mkdir(dir, { recursive: true });
	sandboxes.push(dir);
	const script = join(dir, "app.ts");
	await writeFile(
		script,
		[
			`import { writeFileSync } from "node:fs";`,
			`import { runningRelays } from ${JSON.stringify(join(TUNNEL_DIR, "connectors.ts"))};`,
			`runningRelays().set("t1", { ready: Promise.resolve("connected"), stop: async () => writeFileSync(${JSON.stringify(join(dir, "stopped"))}, "yes") });`,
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
	return { app, exited, marker: join(dir, "stopped") };
};

describe("running relays", () => {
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
		"stops the relay when the app gets %s and still lets the app exit",
		async (signal) => {
			const { app, exited, marker } = await startApp();

			app.kill(signal);

			expect(await exited).toBe(signal);
			await vi.waitFor(
				async () => expect(await readFile(marker, "utf8")).toBe("yes"),
				{
					timeout: 3_000,
				},
			);
		},
	);

	it("registers its signal and exit handlers once per process", () => {
		runningRelays();
		const counts = () =>
			(["exit", "SIGTERM", "SIGINT", "SIGHUP"] as const).map((event) =>
				process.listenerCount(event),
			);
		const before = counts();

		runningRelays();
		runningRelays();

		expect(counts()).toEqual(before);
	});
});
