import { DatabaseSync } from "node:sqlite";

import { beforeAll, describe, expect, it } from "vitest";

import { openFrame } from "@/core/plugins/tunnel/worker/protocol";
import type { RelayEnv, RelayState } from "@/core/plugins/tunnel/worker/relay";
import { SenlyRelay } from "@/core/plugins/tunnel/worker/relay";
import { partialFake } from "@/test-support/partial-fake";

import { KEY } from "./relay-harness";

type RelaySqlRow = ReturnType<
	ReturnType<RelayState["storage"]["sql"]["exec"]>["toArray"]
>[number];

class FakeSocket {
	sent: string[] = [];
	closed: { code: number; reason: string } | undefined;

	constructor(public tags: string[]) {}

	send(message: string | ArrayBufferLike | Blob | ArrayBufferView): void {
		this.sent.push(String(message));
	}

	close(code?: number, reason?: string): void {
		this.closed = { code: code ?? 1000, reason: reason ?? "" };
	}
}

const fakeBySocket = new WeakMap<WebSocket, FakeSocket>();

const asSocket = (socket: FakeSocket): WebSocket => {
	const wrapped = partialFake<WebSocket>(socket);
	fakeBySocket.set(wrapped, socket);
	return wrapped;
};

const toFakeSocket = (socket: WebSocket): FakeSocket => {
	const fake = fakeBySocket.get(socket);
	if (!fake) throw new Error("unexpected non-fake WebSocket");
	return fake;
};

const makeRelay = () => {
	const database = new DatabaseSync(":memory:");
	const sockets: FakeSocket[] = [];
	const state = {
		storage: {
			sql: {
				exec(query: string, ...bindings: never[]) {
					const statement = database.prepare(query);
					if (query.trimStart().toUpperCase().startsWith("SELECT")) {
						return {
							toArray: () => {
								// SAFETY: node:sqlite statement.all() returns row objects whose column names match RelaySqlRow.
								return statement.all(...bindings) as RelaySqlRow[];
							},
						};
					}
					statement.run(...bindings);
					return { toArray: () => [] };
				},
			},
			getAlarm: async () => null,
			setAlarm: async () => {},
		},
		blockConcurrencyWhile(callback: () => Promise<void>) {
			void callback();
		},
		acceptWebSocket(socket: WebSocket, tags: string[]) {
			toFakeSocket(socket).tags = tags;
		},
		getWebSockets: (tag?: string) =>
			sockets.flatMap((socket) =>
				tag === undefined || socket.tags.includes(tag)
					? [asSocket(socket)]
					: [],
			),
		getTags: (socket: WebSocket) => toFakeSocket(socket).tags,
		setWebSocketAutoResponse() {},
	} satisfies RelayState;
	const relay = new SenlyRelay(state, {
		RELAY: partialFake<RelayEnv["RELAY"]>({}),
		CALLBACKS: "[]",
		EXPOSE: "app",
		RELAY_KEY: KEY,
	});
	const join = (tags: string[]) => {
		const socket = new FakeSocket(tags);
		sockets.push(socket);
		return socket;
	};
	return { relay, join };
};

const lastFrame = (socket: FakeSocket) => {
	const frame = openFrame(KEY, socket.sent.at(-1) ?? "");
	if (frame?.t !== "req") throw new Error("Expected a signed request frame");
	return frame;
};

describe("app socket replacement", () => {
	beforeAll(() => {
		Object.assign(globalThis, { WebSocketRequestResponsePair: class {} });
	});

	it("keeps a request of the new app socket and its browser sockets alive when the old socket closes late", async () => {
		const { relay, join } = makeRelay();
		const oldApp = join(["app", "g:1"]);
		const newApp = join(["app", "g:2"]);
		const oldBrowser = join(["c:old", "g:1"]);
		const newBrowser = join(["c:new", "g:2"]);

		const answer = relay.fetch(new Request("https://dev.test/page"));
		const { id } = lastFrame(newApp);
		await relay.webSocketClose(asSocket(oldApp), 1012, "replaced");

		expect(newBrowser.closed).toBeUndefined();
		expect(oldBrowser.closed?.code).toBe(1012);
		await relay.webSocketMessage(
			asSocket(newApp),
			JSON.stringify({ t: "res", id, s: 200, st: "OK", h: [] }),
		);
		await relay.webSocketMessage(
			asSocket(newApp),
			JSON.stringify({ t: "rse", id }),
		);
		expect((await answer).status).toBe(200);
	});

	it("fails the requests and closes the browser sockets of the socket that closes", async () => {
		const { relay, join } = makeRelay();
		const app = join(["app", "g:2"]);
		const browser = join(["c:new", "g:2"]);

		const answer = relay.fetch(new Request("https://dev.test/page"));
		expect(lastFrame(app).t).toBe("req");
		await relay.webSocketClose(asSocket(app), 1006, "gone");

		expect((await answer).status).toBe(502);
		expect(browser.closed?.code).toBe(1012);
	});

	it("ignores frames from a socket that the new connection replaced", async () => {
		const { relay, join } = makeRelay();
		const oldApp = join(["app", "g:1"]);
		const newApp = join(["app", "g:2"]);

		const answer = relay.fetch(new Request("https://dev.test/page"));
		const { id } = lastFrame(newApp);
		await relay.webSocketMessage(
			asSocket(oldApp),
			JSON.stringify({ t: "rerr", id, message: "stale" }),
		);
		await relay.webSocketMessage(
			asSocket(newApp),
			JSON.stringify({ t: "res", id, s: 204, st: "No Content", h: [] }),
		);

		expect((await answer).status).toBe(204);
	});
});
