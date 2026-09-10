import { createServer } from "node:http";
import type {
	IncomingHttpHeaders,
	IncomingMessage,
	ServerResponse,
} from "node:http";

import type { HandshakeInfo } from "./handshake";
import { createStudioGuard, studioOriginAllowlist } from "./security";
import type { StudioGuard } from "./security";
import { renderShellPage } from "./shell";

export { buildHandshake } from "./handshake";
export type { HandshakeInfo } from "./handshake";

const CORS_HEADERS = {
	"access-control-allow-methods": "GET, POST, OPTIONS",
	"access-control-allow-headers": "content-type, x-studio-token",
	"access-control-allow-private-network": "true",
	"access-control-max-age": "86400",
} as const;

export const startStudioConnector = async (options: {
	port: number;
	token: string;
	handshake: HandshakeInfo;
}): Promise<{ url: string; stop(): Promise<void> }> => {
	const allowedOrigins = studioOriginAllowlist(options.port);
	const guard = createStudioGuard(options.token, allowedOrigins);
	const shellHtml = renderShellPage(options.handshake);

	const server = createServer((request, response) => {
		handle(request, response, {
			guard,
			allowedOrigins,
			shellHtml,
			handshake: options.handshake,
		});
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port, "127.0.0.1", () => resolve());
	});

	return {
		url: `http://127.0.0.1:${options.port}`,
		stop: () =>
			new Promise<void>((resolve, reject) => {
				server.closeAllConnections?.();
				// Bun's closeAllConnections also tears down the listener, so
				// a follow-up close() would reject with ERR_SERVER_NOT_RUNNING.
				if (!server.listening) {
					resolve();
					return;
				}
				server.close((error) =>
					error === undefined ? resolve() : reject(error),
				);
			}),
	};
};

type HandleContext = {
	guard: StudioGuard;
	allowedOrigins: string[];
	shellHtml: string;
	handshake: HandshakeInfo;
};

const headerGet = (
	headers: IncomingHttpHeaders,
	name: string,
): string | null => {
	const value = headers[name.toLowerCase()];
	if (value === undefined) return null;
	return Array.isArray(value) ? value.join(", ") : value;
};

const respond = (
	response: ServerResponse,
	status: number,
	body: string,
	headers: Record<string, string>,
): void => {
	response.writeHead(status, headers);
	response.end(body);
};

const handle = (
	request: IncomingMessage,
	response: ServerResponse,
	ctx: HandleContext,
): void => {
	const origin = headerGet(request.headers, "origin");
	const corsOrigin =
		origin !== null && ctx.allowedOrigins.includes(origin) ? origin : null;

	if (request.method === "OPTIONS") {
		const headers: Record<string, string> = { ...CORS_HEADERS };
		if (corsOrigin !== null)
			headers["access-control-allow-origin"] = corsOrigin;
		respond(response, 204, "", headers);
		return;
	}

	const url = new URL(request.url ?? "/", "http://127.0.0.1");

	if (url.pathname === "/") {
		respond(response, 200, ctx.shellHtml, {
			"content-type": "text/html; charset=utf-8",
		});
		return;
	}

	if (url.pathname === "/api/studio/handshake") {
		const verdict = ctx.guard.authorize({
			headers: {
				get: (name: string) => headerGet(request.headers, name),
			},
			url: url.href,
		});
		if (!verdict.ok) {
			respond(
				response,
				verdict.status,
				JSON.stringify({ error: verdict.reason }),
				{ "content-type": "application/json" },
			);
			return;
		}
		const headers: Record<string, string> = {
			"content-type": "application/json",
		};
		if (corsOrigin !== null)
			headers["access-control-allow-origin"] = corsOrigin;
		respond(response, 200, JSON.stringify(ctx.handshake), headers);
		return;
	}

	respond(response, 404, "not found", { "content-type": "text/plain" });
};
