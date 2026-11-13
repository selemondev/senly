import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { expect, it } from "vitest";

import { CONNECT_HEADER } from "@/core/plugins/tunnel/worker/protocol";

import { KEY } from "./relay-harness";

const packageRoot = resolve(__dirname, "../../..");

it("sends the auth header from the real client under Node", async () => {
	const cache = join(packageRoot, "node_modules/.cache");
	await mkdir(cache, { recursive: true });
	const dir = await mkdtemp(join(cache, "senly-relay-node-"));
	try {
		await promisify(execFile)(
			"bun",
			[
				"build",
				"src/plugins/tunnel/client.ts",
				"--target",
				"node",
				"--format",
				"esm",
				"--external",
				"ws",
				"--outfile",
				join(dir, "client.mjs"),
			],
			{ cwd: packageRoot },
		);
		await writeFile(
			join(dir, "check.mjs"),
			`
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { startRelay } from "./client.mjs";

const server = createServer();
const sockets = new WebSocketServer({ server });
const seen = Promise.withResolvers();
sockets.on("connection", (socket, request) => {
	seen.resolve(request.headers[${JSON.stringify(CONNECT_HEADER)}] ?? null);
	socket.close();
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const relay = startRelay({
	url: "http://127.0.0.1:" + server.address().port,
	key: ${JSON.stringify(KEY)},
	origin: "http://127.0.0.1:1",
});
const header = await seen.promise;
await relay.stop();
for (const client of sockets.clients) client.terminate();
server.close();
console.log(JSON.stringify({ runtime: process.versions.bun ? "bun" : "node", version: process.version, header }));
process.exit(0);
`,
		);
		await writeFile(join(dir, "package.json"), '{"type":"module"}');
		const { stdout } = await promisify(execFile)("node", ["check.mjs"], {
			cwd: dir,
		});

		const result = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}");
		expect(result.runtime).toBe("node");
		expect(
			Number(result.version.slice(1).split(".")[0]),
		).toBeGreaterThanOrEqual(24);
		expect(result.header).toMatch(/^\d{10,15}\.[A-Za-z0-9_-]{43}$/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 60_000);
