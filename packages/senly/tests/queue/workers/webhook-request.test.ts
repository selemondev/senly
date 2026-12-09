import { once } from "node:events";
import {
	get,
	type IncomingMessage,
	createServer,
	type Server,
} from "node:http";
import type { AddressInfo } from "node:net";

import type { HostnameResolver } from "@senly/webhooks";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import {
	postWebhook,
	readWebhookResponse,
	validateWebhookDestination,
	webhookFailureMessage,
} from "@/core/queue/workers/webhook-request";

let connections = 0;
let endlessClosed = false;
let server: Server;
let port: number;

beforeAll(async () => {
	server = createServer((req, res) => {
		if (req.url === "/hook") {
			res.writeHead(307, {
				location: `http://127.0.0.1:${port}/latest/meta-data`,
			});
			res.end();
			return;
		}
		if (req.url === "/status-600") {
			res.writeHead(600).end("odd");
			return;
		}
		if (req.url === "/endless") {
			res.writeHead(200);
			const chunk = Buffer.alloc(16 * 1024, "a");
			const pump = () => {
				while (!res.destroyed && res.write(chunk));
			};
			res.on("drain", pump);
			res.on("close", () => {
				endlessClosed = true;
			});
			pump();
			return;
		}
		res.writeHead(200).end("metadata");
	});
	server.on("connection", () => {
		connections++;
	});
	await once(server.listen(0, "127.0.0.1"), "listening");
	// SAFETY: server is listening on a TCP host, so server.address() returns an AddressInfo object.
	const address = server.address() as AddressInfo;
	port = address.port;
});

afterAll(async () => {
	server.close();
	server.closeAllConnections();
	await once(server, "close");
});

beforeEach(() => {
	connections = 0;
	endlessClosed = false;
});

const init = { headers: { "content-type": "application/json" }, body: "{}" };

const fetchMessage = async (path: string): Promise<IncomingMessage> => {
	const request = get(`http://127.0.0.1:${port}${path}`);
	const [message] = await once(request, "response");
	return message;
};

describe("postWebhook", () => {
	it.each([
		["127.0.0.1", "blocked private IPv4 address: 127.0.0.1"],
		["[::1]", "blocked private IPv6 address: ::1"],
	])(
		"refuses the IP-literal host %s without connecting",
		async (host, message) => {
			await expect(
				postWebhook(`http://${host}:${port}/hook`, init),
			).rejects.toMatchObject({
				name: "WebhookDeliveryError",
				message: expect.stringContaining(message),
				retryable: false,
			});
			expect(connections).toBe(0);
		},
	);

	it("does not connect to a private address the hostname rebinds to after validation", async () => {
		const resolveHostname = vi
			.fn<HostnameResolver>()
			.mockResolvedValueOnce(["93.184.216.34"])
			.mockResolvedValue(["127.0.0.1"]);
		const url = `https://rebind.test:${port}/hook`;

		await validateWebhookDestination(url, resolveHostname);
		await expect(postWebhook(url, init, resolveHostname)).rejects.toMatchObject(
			{
				name: "WebhookDeliveryError",
				message: expect.stringContaining(
					"blocked private IPv4 address: 127.0.0.1",
				),
				retryable: false,
			},
		);
		expect(resolveHostname).toHaveBeenCalledTimes(2);
		expect(connections).toBe(0);
	});
});

describe("readWebhookResponse", () => {
	it("keeps a 307 as the response and reports it as a failure", async () => {
		const response = await readWebhookResponse(await fetchMessage("/hook"));

		expect(response.status).toBe(307);
		expect(webhookFailureMessage(response, "No body")).toBe(
			`HTTP 307: redirect to http://127.0.0.1:${port}/latest/meta-data not followed; register the final webhook URL`,
		);
	});

	it("stops reading the body after 64 KiB and closes the connection", async () => {
		const response = await readWebhookResponse(await fetchMessage("/endless"));

		expect((await response.arrayBuffer()).byteLength).toBe(64 * 1024);
		await vi.waitFor(() => expect(endlessClosed).toBe(true));
	});

	it("fails with the status code when it is above 599", async () => {
		await expect(
			readWebhookResponse(await fetchMessage("/status-600")),
		).rejects.toMatchObject({
			name: "WebhookDeliveryError",
			message: expect.stringContaining("HTTP 600"),
			retryable: true,
		});
	});
});
