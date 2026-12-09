import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import {
	createSenlyMcpServer,
	type SenlyMcpServerHandle,
} from "./create-server";
import {
	createSenlyMcpRuntime,
	type CreateSenlyMcpServerOptions,
	type SenlyMcpRuntime,
} from "./runtime";

export interface CreateSenlyMcpHttpHandlerOptions extends CreateSenlyMcpServerOptions {
	/**
	 * When true (default), each HTTP request creates an isolated stateless
	 * transport + McpServer instance, matching the official MCP TypeScript SDK
	 * recommendation for serverless and multi-instance deployments. All of
	 * them share one runtime, so the audit chain stays one chain.
	 * When false, sessions are tracked in memory via the `mcp-session-id` header,
	 * which human approval through elicitation needs.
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
	/** Optional allow-list of `Origin` headers that browsers may send. */
	readonly allowedOrigins?: readonly string[];
	/**
	 * Optional allow-list of `Host` headers, such as `127.0.0.1:3845`. A
	 * DNS-rebinding page reaches the server under its own host name, so a
	 * local server must list the names it is really reached at.
	 */
	readonly allowedHosts?: readonly string[];
	/**
	 * Maximum accepted POST request body size in bytes (default: 4 MiB).
	 */
	readonly maxRequestBodySize?: number;
	/** Stateful sessions idle for longer than this are closed (default: 30 minutes). */
	readonly sessionIdleTimeoutMs?: number;
}

export interface SenlyMcpHttpHandler {
	readonly handleRequest: (request: Request) => Promise<Response>;
	readonly getActiveSessionCount: () => number;
	readonly close: () => Promise<void>;
	readonly runtime: SenlyMcpRuntime;
}

interface ActiveHttpSession {
	readonly handle: SenlyMcpServerHandle;
	readonly transport: WebStandardStreamableHTTPServerTransport;
	lastSeenAt: number;
}

const DEFAULT_SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

const constantTimeTokenEquals = (
	candidateToken: string,
	expectedToken: string,
): boolean => {
	const candidateDigest = createHash("sha256").update(candidateToken).digest();
	const expectedDigest = createHash("sha256").update(expectedToken).digest();
	return timingSafeEqual(candidateDigest, expectedDigest);
};

const extractBearerToken = (
	authorizationHeader: string | null,
): string | null => {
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

const createJsonErrorResponse = (status: number, message: string): Response =>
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

const normalizeHost = (host: string): string => host.trim().toLowerCase();

const originHost = (origin: string): string | null => {
	try {
		return new URL(origin).host.toLowerCase();
	} catch {
		return null;
	}
};

/**
 * Runs `cleanup` once the response body has been read to the end or
 * cancelled, so a streamed (SSE) response is not cut off by closing its
 * transport too early.
 */
const closeWhenBodyEnds = (
	response: Response,
	cleanup: () => Promise<void>,
): Response => {
	if (response.body === null) {
		void cleanup();
		return response;
	}
	let cleaned = false;
	const runCleanup = (): void => {
		if (!cleaned) {
			cleaned = true;
			void cleanup();
		}
	};
	const reader = response.body.getReader();
	const body = new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const { done, value } = await reader.read();
				if (done) {
					controller.close();
					runCleanup();
					return;
				}
				controller.enqueue(value);
			} catch (error) {
				controller.error(error);
				runCleanup();
			}
		},
		async cancel(reason) {
			await reader.cancel(reason).catch(() => undefined);
			runCleanup();
		},
	});
	return new Response(body, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	});
};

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
	const allowedHostSet =
		options.allowedHosts !== undefined && options.allowedHosts.length > 0
			? new Set(options.allowedHosts.map(normalizeHost))
			: null;
	const sessionIdleTimeoutMs =
		options.sessionIdleTimeoutMs ?? DEFAULT_SESSION_IDLE_TIMEOUT_MS;

	const runtime = createSenlyMcpRuntime({
		...options,
		sessionKind: isStateless ? "stateless-http" : "stateful-http",
	});

	const activeSessions = new Map<string, ActiveHttpSession>();

	const closeSession = async (sessionId: string): Promise<void> => {
		const session = activeSessions.get(sessionId);
		activeSessions.delete(sessionId);
		if (session !== undefined) {
			await session.transport.close().catch(() => undefined);
			await session.handle.server.close().catch(() => undefined);
		}
	};

	const sweepIdleSessions = async (now: number): Promise<void> => {
		const expired = [...activeSessions].filter(
			([, session]) => now - session.lastSeenAt > sessionIdleTimeoutMs,
		);
		await Promise.all(expired.map(([sessionId]) => closeSession(sessionId)));
	};

	const sweepTimer = isStateless
		? null
		: setInterval(
				() => {
					void sweepIdleSessions(Date.now());
				},
				Math.max(1_000, Math.min(sessionIdleTimeoutMs, 60_000)),
			);
	sweepTimer?.unref?.();

	const rejectUntrustedRequest = (request: Request): Response | null => {
		const host = request.headers.get("host");
		if (
			allowedHostSet !== null &&
			(host === null || !allowedHostSet.has(normalizeHost(host)))
		) {
			return createJsonErrorResponse(
				403,
				"Host is not in the configured allowedHosts list.",
			);
		}

		const requestOrigin = request.headers.get("origin");
		if (requestOrigin !== null) {
			const fromAllowedOrigin = allowedOriginSet?.has(requestOrigin) ?? false;
			const hostOfOrigin = originHost(requestOrigin);
			const fromAllowedHost =
				allowedOriginSet === null &&
				allowedHostSet !== null &&
				hostOfOrigin !== null &&
				allowedHostSet.has(hostOfOrigin);
			if (!fromAllowedOrigin && !fromAllowedHost) {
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
		return null;
	};

	const handleRequest = async (request: Request): Promise<Response> => {
		const rejection = rejectUntrustedRequest(request);
		if (rejection !== null) {
			return rejection;
		}

		if (isStateless) {
			const serverHandle = createSenlyMcpServer(options, runtime);
			const transport = new WebStandardStreamableHTTPServerTransport({
				sessionIdGenerator: undefined,
				enableJsonResponse,
				maxRequestBodySize: options.maxRequestBodySize,
			});
			const cleanup = async (): Promise<void> => {
				await transport.close().catch(() => undefined);
				await serverHandle.server.close().catch(() => undefined);
			};
			try {
				await serverHandle.server.connect(transport);
				return closeWhenBodyEnds(
					await transport.handleRequest(request),
					cleanup,
				);
			} catch (error) {
				await cleanup();
				throw error;
			}
		}

		const now = Date.now();
		await sweepIdleSessions(now);

		const incomingSessionId = request.headers.get("mcp-session-id");
		if (incomingSessionId !== null) {
			const existingSession = activeSessions.get(incomingSessionId);
			if (existingSession === undefined) {
				return createJsonErrorResponse(
					404,
					"Unknown or expired MCP session identifier.",
				);
			}
			existingSession.lastSeenAt = now;
			return existingSession.transport.handleRequest(request);
		}

		if (request.method.toUpperCase() !== "POST") {
			return createJsonErrorResponse(
				400,
				"Stateful MCP requests without an mcp-session-id header must initialize via POST.",
			);
		}

		const serverHandle = createSenlyMcpServer(options, runtime);
		const transport = new WebStandardStreamableHTTPServerTransport({
			sessionIdGenerator: () => randomUUID(),
			enableJsonResponse,
			maxRequestBodySize: options.maxRequestBodySize,
			onsessioninitialized: (sessionId) => {
				activeSessions.set(sessionId, {
					handle: serverHandle,
					transport,
					lastSeenAt: Date.now(),
				});
			},
			onsessionclosed: async (sessionId) => {
				await closeSession(sessionId);
			},
		});

		await serverHandle.server.connect(transport);
		try {
			const response = await transport.handleRequest(request);
			if (transport.sessionId === undefined) {
				// The request did not initialize a session, so nothing will ever reach this server again.
				return closeWhenBodyEnds(response, async () => {
					await transport.close().catch(() => undefined);
					await serverHandle.server.close().catch(() => undefined);
				});
			}
			return response;
		} catch (error) {
			await transport.close().catch(() => undefined);
			await serverHandle.server.close().catch(() => undefined);
			throw error;
		}
	};

	const close = async (): Promise<void> => {
		if (sweepTimer !== null) {
			clearInterval(sweepTimer);
		}
		await Promise.all(
			[...activeSessions.keys()].map((sessionId) => closeSession(sessionId)),
		);
	};

	return {
		handleRequest,
		getActiveSessionCount: () => activeSessions.size,
		close,
		runtime,
	};
};
