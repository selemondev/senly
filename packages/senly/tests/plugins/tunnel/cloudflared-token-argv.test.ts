import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { startConnector } from "@/core/plugins/tunnel/cloudflared";

const dirs: string[] = [];

afterEach(async () => {
	await Promise.all(
		dirs
			.splice(0)
			.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})),
	);
});

describe("cloudflared connector token", () => {
	it("keeps the tunnel connector token out of the process arguments every user on the machine can list", async () => {
		const dir = join(
			tmpdir(),
			`senly-cloudflared-argv-${process.pid}-${Math.random().toString(36).slice(2)}`,
		);
		await mkdir(dir, { recursive: true });
		dirs.push(dir);
		const argvFile = join(dir, "argv.txt");
		const binary = join(dir, "cloudflared-stub");
		await writeFile(
			binary,
			`#!/bin/sh\necho "$@" > "${argvFile}"\necho "Registered tunnel connection" >&2\nsleep 30\n`,
		);
		await chmod(binary, 0o755);

		const token = "eyJhIjoiY29ubmVjdG9yLXRva2VuLXNlY3JldCJ9";
		const connector = startConnector({
			binary,
			token,
			origin: "http://localhost:3000",
			restart: false,
		});
		try {
			expect(await connector.ready).toBe("connected");
			const argv = await readFile(argvFile, "utf8");
			expect(argv).not.toContain(token);
		} finally {
			await connector.stop();
		}
	});
});
