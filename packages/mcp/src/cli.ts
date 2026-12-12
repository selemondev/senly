#!/usr/bin/env node
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import { parseArgs } from "node:util";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import type { McpExecutionMode } from "./security/policy-gate";
import {
	createPostgresReadOnlyExecutor,
	type PostgresPoolLike,
	type SqlQueryExecutor,
} from "./security/sql-guard";
import { createSenlyMcpServer } from "./server/create-server";
import { createSenlyMcpHttpHandler } from "./server/http-handler";

const DEFAULT_MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

class RequestBodyTooLargeError extends Error {
	public override readonly name = "RequestBodyTooLargeError";
}

const parseCurrencyCaps = (
	rawCaps: readonly string[],
	flag = "--cap",
): Record<string, number> => {
	const capsByCurrency = new Map<string, number>();
	for (const entry of rawCaps) {
		const [currencyCode, rawAmount] = entry.split("=");
		const parsedAmount = Number(rawAmount);
		if (
			entry.split("=").length !== 2 ||
			currencyCode === undefined ||
			capsByCurrency.has(currencyCode.trim().toUpperCase()) ||
			!/^[A-Za-z]{3}$/.test(currencyCode.trim()) ||
			rawAmount === undefined ||
			!/^\d+$/.test(rawAmount.trim()) ||
			!Number.isSafeInteger(parsedAmount)
		) {
			throw new Error(
				`Invalid ${flag} value '${entry}'. Expected ISO_CURRENCY=MINOR_UNITS (e.g. ${flag} USD=50000).`,
			);
		}
		capsByCurrency.set(currencyCode.trim().toUpperCase(), parsedAmount);
	}
	return Object.fromEntries(capsByCurrency);
};

const TEXT_ENCODER = new TextEncoder();

const readNodeRequestBody = async (
	incomingMessage: IncomingMessage,
	maximumBytes: number,
): Promise<Uint8Array<ArrayBuffer>> => {
	const declaredLength = Number(
		incomingMessage.headers["content-length"] ?? "0",
	);
	if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
		throw new RequestBodyTooLargeError(
			`Request body exceeds ${maximumBytes} bytes.`,
		);
	}
	const chunks: Uint8Array[] = [];
	let totalByteLength = 0;
	for await (const chunk of incomingMessage) {
		const normalizedChunk =
			chunk instanceof Uint8Array
				? new Uint8Array(chunk)
				: TEXT_ENCODER.encode(String(chunk));
		totalByteLength += normalizedChunk.byteLength;
		if (totalByteLength > maximumBytes) {
			incomingMessage.destroy();
			throw new RequestBodyTooLargeError(
				`Request body exceeds ${maximumBytes} bytes.`,
			);
		}
		chunks.push(normalizedChunk);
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
	maximumBytes: number,
): Promise<Request> => {
	const method = (incomingMessage.method ?? "GET").toUpperCase();
	const requestUrl = new URL(
		incomingMessage.url ?? "/",
		`http://${host}:${port}`,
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
	const bodyBytes = hasBody
		? await readNodeRequestBody(incomingMessage, maximumBytes)
		: undefined;

	return new Request(requestUrl.toString(), {
		method,
		headers,
		body:
			bodyBytes !== undefined && bodyBytes.byteLength > 0
				? bodyBytes
				: undefined,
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
	const cancelOnDisconnect = (): void => {
		void reader.cancel().catch(() => undefined);
	};
	serverResponse.on("close", cancelOnDisconnect);
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done || serverResponse.destroyed) {
				break;
			}
			serverResponse.write(value);
		}
	} finally {
		serverResponse.off("close", cancelOnDisconnect);
		reader.releaseLock();
		if (!serverResponse.writableEnded) {
			serverResponse.end();
		}
	}
};

const writeJsonError = (
	serverResponse: ServerResponse,
	status: number,
	message: string,
): void => {
	if (serverResponse.headersSent) {
		serverResponse.destroy();
		return;
	}
	serverResponse.statusCode = status;
	serverResponse.setHeader("content-type", "application/json");
	serverResponse.end(JSON.stringify({ error: message }));
};

/**
 * Builds a read-only SQL executor from SENLY_MCP_DATABASE_URL when the
 * optional `pg` package is installed. Use a dedicated reporting role.
 */
const createSqlExecutorFromEnvironment = async (): Promise<
	SqlQueryExecutor | undefined
> => {
	const databaseUrl = process.env.SENLY_MCP_DATABASE_URL?.trim();
	if (databaseUrl === undefined || databaseUrl === "") {
		return undefined;
	}
	let pgModule: unknown;
	try {
		// A variable specifier keeps `pg` an optional runtime dependency.
		const optionalModuleName = "pg";
		pgModule = await import(optionalModuleName);
	} catch {
		throw new Error(
			"SENLY_MCP_DATABASE_URL is set, but the optional 'pg' package is not installed.",
		);
	}
	const pgPoolSchema = z.object({
		Pool: z.custom<
			new (config: {
				connectionString: string;
				max: number;
			}) => PostgresPoolLike
		>((value) => value instanceof Function),
	});
	const pgModuleSchema = z.union([
		z.object({ default: pgPoolSchema }),
		pgPoolSchema,
	]);
	const parsed = pgModuleSchema.safeParse(pgModule);
	if (!parsed.success) {
		throw new Error("The installed 'pg' package does not export Pool.");
	}
	const PoolConstructor =
		"default" in parsed.data ? parsed.data.default.Pool : parsed.data.Pool;
	const pool = new PoolConstructor({
		connectionString: databaseUrl,
		max: 2,
	});
	return createPostgresReadOnlyExecutor(pool);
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
			"openapi-file": { type: "string" },
			"docs-dir": { type: "string" },
			"audit-log": { type: "string" },
			workspace: { type: "string" },
			cap: { type: "string", multiple: true },
			"daily-cap": { type: "string", multiple: true },
			"budget-file": { type: "string" },
			"budget-principal": { type: "string" },
			"allowed-origin": { type: "string", multiple: true },
			"allowed-host": { type: "string", multiple: true },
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

	const dailyCaps = values["daily-cap"];
	const file = values["budget-file"];
	const principal = values["budget-principal"];
	if (
		(dailyCaps !== undefined ||
			file !== undefined ||
			principal !== undefined) &&
		(!dailyCaps?.length || !file || !principal)
	) {
		throw new Error(
			"--daily-cap requires --budget-file and --budget-principal together.",
		);
	}
	const serverOptions = {
		dailyBudget:
			dailyCaps && file && principal
				? {
						file,
						principal,
						limits: parseCurrencyCaps(dailyCaps, "--daily-cap"),
					}
				: undefined,
		mode: executionMode,
		baseUrl: values["base-url"],
		openApiPath: values["openapi-path"],
		openApiFile: values["openapi-file"],
		docsDirectory: values["docs-dir"],
		auditLogPath: values["audit-log"],
		workspaceDirectory: values.workspace,
		currencyCapsMinorUnits: parseCurrencyCaps(values.cap ?? []),
		sqlExecutor: await createSqlExecutorFromEnvironment(),
	};

	if (transportKind === "stdio") {
		const { server } = createSenlyMcpServer({
			...serverOptions,
			sessionKind: "stdio",
		});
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

	const serverToken = process.env.SENLY_MCP_SERVER_TOKEN?.trim() || undefined;
	const isLoopback = LOOPBACK_HOSTS.has(listenHost.toLowerCase());
	if (!isLoopback && serverToken === undefined) {
		throw new Error(
			`Refusing to listen on ${listenHost} without SENLY_MCP_SERVER_TOKEN. Set a token, or bind to 127.0.0.1.`,
		);
	}

	const allowedHosts = [
		...(isLoopback
			? [
					`127.0.0.1:${listenPort}`,
					`localhost:${listenPort}`,
					`[::1]:${listenPort}`,
				]
			: []),
		...(values["allowed-host"] ?? []),
	];

	const httpHandler = createSenlyMcpHttpHandler({
		...serverOptions,
		stateless: !(values.stateful ?? false),
		expectedAuthToken: serverToken,
		allowedHosts,
		allowedOrigins: values["allowed-origin"],
		maxRequestBodySize: DEFAULT_MAX_REQUEST_BODY_BYTES,
	});

	const httpServer = createServer((incomingMessage, serverResponse) => {
		const requestUrl = new URL(
			incomingMessage.url ?? "/",
			`http://${listenHost}:${listenPort}`,
		);
		if (requestUrl.pathname !== endpointPath) {
			writeJsonError(serverResponse, 404, "Not found");
			return;
		}

		void toWebRequest(
			incomingMessage,
			listenHost,
			listenPort,
			DEFAULT_MAX_REQUEST_BODY_BYTES,
		)
			.then((webRequest) => httpHandler.handleRequest(webRequest))
			.then((webResponse) => writeWebResponse(webResponse, serverResponse))
			.catch(
				// STRUCTURAL: Promise rejection handler formats any thrown error into an HTTP JSON error response.
				(error: unknown) => {
					if (error instanceof RequestBodyTooLargeError) {
						writeJsonError(serverResponse, 413, error.message);
						return;
					}
					writeJsonError(
						serverResponse,
						500,
						error instanceof Error ? error.message : String(error),
					);
				},
			);
	});

	await new Promise<void>((resolve) => {
		httpServer.listen(listenPort, listenHost, () => resolve());
	});

	console.error(
		`@senly/mcp listening on http://${listenHost}:${listenPort}${endpointPath}`,
	);
};

main().catch(
	// STRUCTURAL: Top-level CLI rejection handler formats any thrown error before exiting.
	(error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`@senly/mcp failed to start: ${message}`);
		process.exit(1);
	},
);
