import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface RecordedRequest {
	method: string;
	path: string;
	headers: IncomingMessage["headers"];
	body: unknown;
}

export type Handler = (
	request: RecordedRequest,
	response: ServerResponse,
) => void;

export interface DevApp {
	url: string;
	requests: RecordedRequest[];
	close: () => Promise<void>;
}

export interface TestProject {
	dir: string;
	cleanup: () => Promise<void>;
}

export const startDevApp = async (handler: Handler): Promise<DevApp> => {
	const requests: RecordedRequest[] = [];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const text = Buffer.concat(chunks).toString("utf8");
			const request: RecordedRequest = {
				method: req.method ?? "GET",
				path: req.url ?? "/",
				headers: req.headers,
				body: text === "" ? undefined : JSON.parse(text),
			};
			requests.push(request);
			handler(request, res);
		});
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	// SAFETY: a server listening on a TCP port always reports an AddressInfo.
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
		requests,
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
};

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| JsonValue[]
	| { [key: string]: JsonValue };

export const json = (
	response: ServerResponse,
	status: number,
	body: JsonValue,
): void => {
	response.writeHead(status, { "content-type": "application/json" });
	response.end(JSON.stringify(body));
};

export const CONNECTED = {
	state: "connected",
	url: "https://pay-dev.example.com",
	workerName: "senly-app",
	hostname: "pay-dev.example.com",
};

export const makeProject = async (
	options: { basePath?: string; secret?: string } = {},
): Promise<TestProject> => {
	const dir = await mkdtemp(join(tmpdir(), "senly-dev-app-"));
	await mkdir(join(dir, "src"), { recursive: true });
	const { secret, ...billingOptions } = options;
	await writeFile(
		join(dir, "src/billing.ts"),
		`export const billing = { $schema: {}, options: ${JSON.stringify(billingOptions)} };\n`,
	);
	if (secret !== undefined) {
		await writeFile(join(dir, ".env"), `SENLY_WEBHOOK_SECRET=${secret}\n`);
	}
	return {
		dir,
		cleanup: () => rm(dir, { recursive: true, force: true }),
	};
};
