import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
	postWebhook,
	webhookFailureMessage,
} from "@/core/queue/workers/webhook-request";

const hits: string[] = [];
let server: Server;
let port: number;

beforeAll(async () => {
	server = createServer((req, res) => {
		hits.push(req.url ?? "");
		if (req.url === "/hook") {
			res.writeHead(307, {
				location: `http://127.0.0.1:${port}/latest/meta-data`,
			});
			res.end();
			return;
		}
		res.writeHead(200).end("metadata");
	});
	await once(server.listen(0, "127.0.0.1"), "listening");
	port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
	server.close();
	await once(server, "close");
});

beforeEach(() => {
	hits.length = 0;
});

const init = { headers: { "content-type": "application/json" }, body: "{}" };

describe("postWebhook", () => {
	it("does not follow a 307 to a private address and reports it as a failure", async () => {
		const response = await postWebhook(`http://127.0.0.1:${port}/hook`, init);

		expect(response.status).toBe(307);
		expect(hits).toEqual(["/hook"]);
		expect(webhookFailureMessage(response, "No body")).toBe(
			`HTTP 307: redirect to http://127.0.0.1:${port}/latest/meta-data not followed; register the final webhook URL`,
		);
	});
});
