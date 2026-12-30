import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { expect, it } from "vitest";
import { WebSocketServer } from "ws";
import * as z from "zod";

import { startRelay } from "@/core/plugins/tunnel/client";
import {
	CONNECT_HEADER,
	signFrame,
	type RelayToApp,
} from "@/core/plugins/tunnel/worker/protocol";

import { KEY, startFakeRelay, startOrigin, until } from "./relay-harness";

const packageRoot = resolve(__dirname, "../../..");

it("authenticates under Node and reuses the local socket when responses beat the end frame", async () => {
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
		const requests = ["first", "second", "third"].map((id) => ({
			start: signFrame(KEY, {
				t: "req",
				id,
				m: "POST",
				u: "/test",
				end: false,
				ip: null,
				h: [
					["host", "localhost"],
					["content-length", "3"],
				],
			}),
			chunk: signFrame(KEY, { t: "rqb", id, d: "YWJj" }),
			end: signFrame(KEY, { t: "rqe", id }),
		}));
		await writeFile(
			join(dir, "check.mjs"),
			`
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { startRelay } from "./client.mjs";

const server = createServer();
const bodies = [];
let connections = 0;
const local = createServer(async (request, response) => {
	let body = "";
	for await (const chunk of request) body += chunk;
	bodies.push(body);
	response.end("ok");
});
local.on("connection", () => connections++);
await new Promise((done) => local.listen(0, "127.0.0.1", done));
const sockets = new WebSocketServer({ server });
const requests = ${JSON.stringify(requests)};
const seen = Promise.withResolvers();
sockets.on("connection", (socket, request) => {
	socket.on("message", (message) => {
		const frame = JSON.parse(String(message));
		if (frame.t === "rse") socket.send(requests.shift().end);
		if (!requests.length) return seen.resolve(request.headers[${JSON.stringify(CONNECT_HEADER)}] ?? null);
		if (frame.t !== "ready" && frame.t !== "rse") return;
		socket.send(requests[0].start);
		socket.send(requests[0].chunk);
	});
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const relay = startRelay({
	url: "http://127.0.0.1:" + server.address().port,
	key: ${JSON.stringify(KEY)},
	origin: "http://127.0.0.1:" + local.address().port,
});
const header = await seen.promise;
await relay.stop();
for (const client of sockets.clients) client.terminate();
server.close();
local.close();
console.log(JSON.stringify({ runtime: process.versions.bun ? "bun" : "node", version: process.version, header, connections, bodies }));
process.exit(0);
`,
		);
		await writeFile(join(dir, "package.json"), '{"type":"module"}');
		const { stdout } = await promisify(execFile)("node", ["check.mjs"], {
			cwd: dir,
			timeout: 15000,
		});

		const result = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}");
		expect(result.runtime).toBe("node");
		expect(result.bodies).toEqual(["abc", "abc", "abc"]);
		expect(result.connections).toBe(1);
		expect(
			Number(result.version.slice(1).split(".")[0]),
		).toBeGreaterThanOrEqual(24);
		expect(result.header).toMatch(/^\d{10,15}\.[A-Za-z0-9_-]{43}$/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 60_000);

const queued = (id: string): RelayToApp => ({
	t: "cb",
	id,
	at: 1,
	replay: true,
	kind: "event",
	m: "POST",
	u: "/" + id,
	h: [["host", "localhost"]],
	d: "",
	ip: null,
});

it("leaves an incomplete 200 response unacknowledged and accepts its replay", async () => {
	let complete = false;
	const origin = await startOrigin((request, response) => {
		if (request.url === "/first" && !complete) {
			complete = true;
			response.writeHead(200, { "content-length": "10" });
			response.write("cut", () => response.destroy());
			return;
		}
		response.end("ok");
	});
	const worker = await startFakeRelay();
	const relay = startRelay({ url: worker.url, key: KEY, origin: origin.url });
	try {
		await relay.ready;
		await worker.connected;
		worker.send(queued("first"));
		worker.send(queued("second"));
		worker.send(queued("first"));
		await until(() => worker.received.length >= 3);
		expect(worker.received).toEqual([
			{ t: "ready" },
			{ t: "ack", id: "second" },
			{ t: "ack", id: "first" },
		]);
		expect(origin.requests.map((request) => request.url)).toEqual([
			"/first",
			"/second",
			"/first",
		]);
	} finally {
		await relay.stop();
		await worker.close();
		await origin.close();
	}
});

it("cancels blocked requests and discards stale work on disconnect and shutdown", async () => {
	const closed: string[] = [];
	const origin = await startOrigin((request, response) => {
		response.once("close", () => closed.push(request.url));
	});
	const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
	await once(server, "listening");
	const { port } = z.object({ port: z.number() }).parse(server.address());
	let connections = 0;
	server.on("connection", (socket) => {
		const batch = ++connections === 1 ? ["pending", "stale"] : ["fresh"];
		socket.once("message", () => {
			for (const id of batch) socket.send(signFrame(KEY, queued(id)));
		});
	});
	const relay = startRelay({
		url: "http://127.0.0.1:" + port,
		key: KEY,
		origin: origin.url,
	});
	try {
		await relay.ready;
		await until(() => origin.requests.length === 1);
		for (const socket of server.clients) socket.terminate();
		await until(() => origin.requests.length >= 2);
		await relay.stop();
		await until(() => closed.length >= 2);
		expect(origin.requests.map((request) => request.url)).toEqual([
			"/pending",
			"/fresh",
		]);
		expect(closed.sort()).toEqual(["/fresh", "/pending"]);
	} finally {
		await relay.stop();
		for (const socket of server.clients) socket.terminate();
		server.close();
		await origin.close();
	}
}, 30_000);
