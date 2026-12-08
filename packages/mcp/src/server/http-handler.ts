import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import {
	createSenlyMcpServer,
	type CreateSenlyMcpServerOptions,
	type SenlyMcpServerHandle,
} from "./create-server";

export interface CreateSenlyMcpHttpHandlerOptions
	extends CreateSenlyMcpServerOptions {
	/**
	 * When true (default), each HTTP request creates an isolated stateless
	 * transport + McpServer instance, matching the official MCP TypeScript SDK
	 * recommendation for serverless and multi-instance deployments.
	 * When false, sessions are tracked in memory via the `mcp-session-id` header.
	 */
	readonly stateless?: boolean;
	/**
	 * When true, returns application/json responses instead of SSE streams.
	 * Defaults to true in stateless mode and false in stateful mode.
	 */
	readonly enableJsonResponse?: boolean;
	/**
	 * Optional Bearer token required on incoming MCP HTTP requests.
	 * Verified in constant time. Never logged or echoed.
	 */
	readonly expectedAuthToken?: string;
	/**
	 * Optional allow-list of Origin headers for DNS rebinding and CSRF protection.
	 */
	readonly allowedOrigins?: readonly string[];
	/**
	 * Maximum accepted POST request body size in bytes (default: 4 MiB).
	 */
	readonly maxRequestBodySize?: number;
}

export interface SenlyMcpHttpHandler {
	readonly handleRequest: (request: Request) => Promise<Response>;
	readonly getActiveSessionCount: () => number;
	readonly close: () => Promise<void>;
}

interface ActiveHttpSession {
	readonly handle: SenlyMcpServerHandle;
	readonly transport: WebStandardStreamableHTTPServerTransport;
}

const constantTimeTokenEquals = (
	candidateToken: string,
	expectedToken: string,
): boolean => {
	const candidateDigest = createHash("sha256").update(candidateToken).digest();
	const expectedDigest = createHash("sha256").update(expectedToken).digest();
	return timingSafeEqual(candidateDigest, expectedDigest);
};

const extractBearerToken = (authorizationHeader: string | null): string | null => {
	if (authorizationHeader === null) {
		return null;
	}
	const trimmed = authorizationHeader.trim();
	if (!trimmed.toLowerCase().startsWith("bearer ")) {
		return null;
	}
	const token = trimmed.slice(7).trim();
	return token.length > 0 ? token : null;
};

const createJsonErrorResponse = (
	status: number,
	message: string,
): Response =>
	new Response(
		JSON.stringify({
			jsonrpc: "2.0",
			error: {
				code: -32000,
				message,
			},
			id: null,
		}),
		{
			status,
			headers: { "content-type": "application/json" },
		},
	);

export const createSenlyMcpHttpHandler = (
	options: CreateSenlyMcpHttpHandlerOptions = {},
): SenlyMcpHttpHandler => {
	const isStateless = options.stateless ?? true;
	const enableJsonResponse = options.enableJsonResponse ?? isStateless;
	const expectedAuthToken = options.expectedAuthToken?.trim() || undefined;
	const allowedOriginSet =
		options.allowedOrigins !== undefined && options.allowedOrigins.length > 0
			? new Set(options.allowedOrigins)
			: null;

	const activeSessions = new Map<string, ActiveHttpSession>();

	const handleRequest = async (request: Request): Promise<Response> => {
		if (allowedOriginSet !== null) {
			const requestOrigin = request.headers.get("origin");
			if (requestOrigin !== null && !allowedOriginSet.has(requestOrigin)) {
				return createJsonErrorResponse(
					403,
					"Origin is not in the configured allowedOrigins list.",
				);
			}
		}

		if (expectedAuthToken !== undefined) {
			const presentedToken = extractBearerToken(
				request.headers.get("authorization"),
			);
			if (
				presentedToken === null ||
				!constantTimeTokenEquals(presentedToken, expectedAuthToken)
			) {
				return createJsonErrorResponse(
					401,
					"Missing or invalid MCP Bearer authorization token.",
				);
			}
		}

		if (isStateless) {
			const serverHandle = createSenlyMcpServer(options);
			const transport = new WebStandardStreamableHTTPServerTransport({
				sessionIdGenerator: undefined,
				enableJsonResponse,
				maxRequestBodySize: options.maxRequestBodySize,
			});

			try {
				await serverHandle.server.connect(transport);
				return await transport.handleRequest(request);
			} finally {
				await transport.close().catch(() => undefined);
				await serverHandle.server.close().catch(() => undefined);
			}
		}

		const incomingSessionId = request.headers.get("mcp-session-id");
		if (incomingSessionId !== null) {
			const existingSession = activeSessions.get(incomingSessionId);
			if (existingSession === undefined) {
				return createJsonErrorResponse(
					404,
					"Unknown or expired MCP session identifier.",
				);
			}
			return existingSession.transport.handleRequest(request);
		}

		if (request.method.toUpperCase() !== "POST") {
			return createJsonErrorResponse(
				400,
				"Stateful MCP requests without an mcp-session-id header must initialize via POST.",
			);
		}

		const serverHandle = createSenlyMcpServer(options);
		const transport = new WebStandardStreamableHTTPServerTransport({
			sessionIdGenerator: () => randomUUID(),
			enableJsonResponse,
			maxRequestBodySize: options.maxRequestBodySize,
			onsessioninitialized: (sessionId) => {
				activeSessions.set(sessionId, {
					handle: serverHandle,
					transport,
				});
			},
			onsessionclosed: async (sessionId) => {
				const closedSession = activeSessions.get(sessionId);
				activeSessions.delete(sessionId);
				if (closedSession !== undefined) {
					await closedSession.handle.server.close().catch(() => undefined);
				}
			},
		});

		await serverHandle.server.connect(transport);
		return transport.handleRequest(request);
	};

	const close = async (): Promise<void> => {
		const sessionsToClose = Array.from(activeSessions.values());
		activeSessions.clear();
		await Promise.all(
			sessionsToClose.map(async (session) => {
				await session.transport.close().catch(() => undefined);
				await session.handle.server.close().catch(() => undefined);
			}),
		);
	};

	return {
		handleRequest,
		getActiveSessionCount: () => activeSessions.size,
		close,
	};
};
