#!/usr/bin/env node
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { parseArgs } from "node:util";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import type { McpExecutionMode } from "./security/policy-gate";
import { createSenlyMcpServer } from "./server/create-server";
import { createSenlyMcpHttpHandler } from "./server/http-handler";

const parseCurrencyCaps = (
	rawCaps: readonly string[],
): Record<string, number> => {
	const capsByCurrency: Record<string, number> = {};
	for (const entry of rawCaps) {
		const [currencyCode, rawAmount] = entry.split("=");
		const parsedAmount = Number(rawAmount);
		if (
			currencyCode === undefined ||
			currencyCode.trim().length !== 3 ||
			!Number.isInteger(parsedAmount) ||
			parsedAmount < 0
		) {
			throw new Error(
				`Invalid --cap value '${entry}'. Expected ISO_CURRENCY=MINOR_UNITS (e.g. --cap USD=50000).`,
			);
		}
		capsByCurrency[currencyCode.trim().toUpperCase()] = parsedAmount;
	}
	return capsByCurrency;
};

const TEXT_ENCODER = new TextEncoder();

const readNodeRequestBody = async (
	incomingMessage: IncomingMessage,
): Promise<Uint8Array<ArrayBuffer>> => {
	const chunks: Uint8Array[] = [];
	let totalByteLength = 0;
	for await (const chunk of incomingMessage) {
		const normalizedChunk =
			typeof chunk === "string"
				? TEXT_ENCODER.encode(chunk)
				: new Uint8Array(chunk);
		chunks.push(normalizedChunk);
		totalByteLength += normalizedChunk.byteLength;
	}
	const combinedBytes = new Uint8Array(new ArrayBuffer(totalByteLength));
	let offset = 0;
	for (const chunk of chunks) {
		combinedBytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return combinedBytes;
};

const toWebRequest = async (
	incomingMessage: IncomingMessage,
	host: string,
	port: number,
): Promise<Request> => {
	const method = (incomingMessage.method ?? "GET").toUpperCase();
	const requestUrl = new URL(
		incomingMessage.url ?? "/",
		`http://${incomingMessage.headers.host ?? `${host}:${port}`}`,
	);
	const headers = new Headers();
	for (const [headerName, headerValue] of Object.entries(
		incomingMessage.headers,
	)) {
		if (Array.isArray(headerValue)) {
			for (const entry of headerValue) {
				headers.append(headerName, entry);
			}
		} else if (headerValue !== undefined) {
			headers.set(headerName, headerValue);
		}
	}

	const hasBody = method !== "GET" && method !== "HEAD";
	const bodyBytes = hasBody ? await readNodeRequestBody(incomingMessage) : undefined;

	return new Request(requestUrl.toString(), {
		method,
		headers,
		body: bodyBytes !== undefined && bodyBytes.byteLength > 0 ? bodyBytes : undefined,
	});
};

const writeWebResponse = async (
	webResponse: Response,
	serverResponse: ServerResponse,
): Promise<void> => {
	serverResponse.statusCode = webResponse.status;
	webResponse.headers.forEach((headerValue, headerName) => {
		serverResponse.setHeader(headerName, headerValue);
	});

	if (webResponse.body === null) {
		serverResponse.end();
		return;
	}

	const reader = webResponse.body.getReader();
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			serverResponse.write(value);
		}
	} finally {
		reader.releaseLock();
		serverResponse.end();
	}
};

const main = async (): Promise<void> => {
	const { values } = parseArgs({
		options: {
			mode: { type: "string" },
			transport: { type: "string", default: "stdio" },
			host: { type: "string", default: "127.0.0.1" },
			port: { type: "string", default: "3845" },
			path: { type: "string", default: "/mcp" },
			stateful: { type: "boolean", default: false },
			"base-url": { type: "string" },
			"openapi-path": { type: "string" },
			"docs-dir": { type: "string" },
			"audit-log": { type: "string" },
			workspace: { type: "string" },
			cap: { type: "string", multiple: true },
		},
		strict: true,
	});

	const requestedMode = values.mode;
	let executionMode: McpExecutionMode | undefined;
	if (requestedMode !== undefined) {
		if (
			requestedMode !== "read-only" &&
			requestedMode !== "dev" &&
			requestedMode !== "operate"
		) {
			throw new Error(
				`Invalid --mode '${requestedMode}'. Expected read-only, dev, or operate.`,
			);
		}
		executionMode = requestedMode;
	}

	const transportKind = values.transport ?? "stdio";
	if (transportKind !== "stdio" && transportKind !== "http") {
		throw new Error(
			`Invalid --transport '${transportKind}'. Expected stdio or http.`,
		);
	}

	const currencyCapsMinorUnits = parseCurrencyCaps(values.cap ?? []);

	const serverOptions = {
		mode: executionMode,
		baseUrl: values["base-url"],
		openApiPath: values["openapi-path"],
		docsDirectory: values["docs-dir"],
		auditLogPath: values["audit-log"],
		workspaceDirectory: values.workspace,
		currencyCapsMinorUnits,
	};

	if (transportKind === "stdio") {
		const { server } = createSenlyMcpServer(serverOptions);
		const transport = new StdioServerTransport();
		await server.connect(transport);
		console.error("@senly/mcp listening on stdio");
		return;
	}

	const listenHost = values.host ?? "127.0.0.1";
	const listenPort = Number(values.port ?? "3845");
	const endpointPath = values.path ?? "/mcp";

	if (!Number.isInteger(listenPort) || listenPort <= 0 || listenPort > 65535) {
		throw new Error(`Invalid --port '${values.port}'. Expected 1-65535.`);
	}

	const httpHandler = createSenlyMcpHttpHandler({
		...serverOptions,
		stateless: !(values.stateful ?? false),
		expectedAuthToken: process.env.SENLY_MCP_SERVER_TOKEN,
	});

	const httpServer = createServer((incomingMessage, serverResponse) => {
		const requestUrl = new URL(
			incomingMessage.url ?? "/",
			`http://${listenHost}:${listenPort}`,
		);
		if (requestUrl.pathname !== endpointPath) {
			serverResponse.statusCode = 404;
			serverResponse.setHeader("content-type", "application/json");
			serverResponse.end(JSON.stringify({ error: "Not found" }));
			return;
		}

		void toWebRequest(incomingMessage, listenHost, listenPort)
			.then((webRequest) => httpHandler.handleRequest(webRequest))
			.then((webResponse) => writeWebResponse(webResponse, serverResponse))
			.catch((error: unknown) => {
				const message = error instanceof Error ? error.message : String(error);
				serverResponse.statusCode = 500;
				serverResponse.setHeader("content-type", "application/json");
				serverResponse.end(JSON.stringify({ error: message }));
			});
	});

	await new Promise<void>((resolve) => {
		httpServer.listen(listenPort, listenHost, () => resolve());
	});

	console.error(
		`@senly/mcp listening on http://${listenHost}:${listenPort}${endpointPath}`,
	);
};

main().catch((error: unknown) => {
	const message = error instanceof Error ? error.message : String(error);
	console.error(`@senly/mcp failed to start: ${message}`);
	process.exit(1);
});
