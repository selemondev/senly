import { createServer } from "node:http";
import type {
	IncomingHttpHeaders,
	IncomingMessage,
	ServerResponse,
} from "node:http";

import type { DatabaseLane } from "../lanes/database";
import {
	DATABASE_LANE_BASE,
	decodeRowsQuery,
} from "../lanes/database/contract";
import type {
	RowCount,
	RowsPage,
	SchemaSnapshot,
} from "../lanes/database/contract";
import {
	DATABASE_ERROR_STATUS,
	StudioDatabaseError,
} from "../lanes/database/errors";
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
	/** Absent when the connector runs without a readable database. */
	database?: DatabaseLane | undefined;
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
			database: options.database ?? null,
		});
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port, "127.0.0.1", () => resolve());
	});

	const closeServer = (): Promise<void> =>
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
		});

	return {
		url: `http://127.0.0.1:${options.port}`,
		stop: async () => {
			await closeServer();
			// The lane owns the driver handle it opened for this run.
			await options.database?.close();
		},
	};
};

type HandleContext = {
	guard: StudioGuard;
	allowedOrigins: string[];
	shellHtml: string;
	handshake: HandshakeInfo;
	database: DatabaseLane | null;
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

	if (
		url.pathname === `${DATABASE_LANE_BASE}/schema` ||
		url.pathname === `${DATABASE_LANE_BASE}/rows` ||
		url.pathname === `${DATABASE_LANE_BASE}/count`
	) {
		// The lane reads asynchronously; `serveDatabase` owns the response and
		// answers every failure itself, so nothing can escape this handler.
		void serveDatabase(request, response, url, ctx, corsOrigin);
		return;
	}

	respond(response, 404, "not found", { "content-type": "text/plain" });
};

const readDatabase = async (
	lane: DatabaseLane,
	url: URL,
): Promise<SchemaSnapshot | RowsPage | RowCount> => {
	if (url.pathname === `${DATABASE_LANE_BASE}/schema`) return lane.schema();

	const parsed = decodeRowsQuery(url.searchParams);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		throw new StudioDatabaseError(
			"invalid_query",
			issue === undefined
				? "the rows query could not be parsed."
				: `${issue.path.join(".") || "query"}: ${issue.message}`,
		);
	}
	return url.pathname === `${DATABASE_LANE_BASE}/rows`
		? lane.rows(parsed.data)
		: lane.count(parsed.data);
};

const serveDatabase = async (
	request: IncomingMessage,
	response: ServerResponse,
	url: URL,
	ctx: HandleContext,
	corsOrigin: string | null,
): Promise<void> => {
	const headers: Record<string, string> = {
		"content-type": "application/json",
	};
	// Echo the allowlisted origin on every answer, errors included: the hosted
	// UI cannot read a 401 body it is not allowed to see.
	if (corsOrigin !== null) headers["access-control-allow-origin"] = corsOrigin;

	const verdict = ctx.guard.authorize({
		headers: { get: (name: string) => headerGet(request.headers, name) },
		url: url.href,
	});
	if (!verdict.ok) {
		respond(
			response,
			verdict.status,
			JSON.stringify({ error: verdict.reason }),
			headers,
		);
		return;
	}

	const failure =
		request.method === "GET"
			? null
			: new StudioDatabaseError(
					"invalid_query",
					`the database lane is read-only; ${request.method ?? "that method"} is not allowed.`,
				);
	const lane = ctx.database;
	if (failure !== null || lane === null) {
		const error =
			failure ??
			new StudioDatabaseError(
				"no_sql_access",
				"this connector was started without a readable database, so the explorer has nothing to read.",
			);
		respond(
			response,
			DATABASE_ERROR_STATUS[error.code],
			JSON.stringify({ code: error.code, message: error.message }),
			headers,
		);
		return;
	}

	try {
		respond(
			response,
			200,
			JSON.stringify(await readDatabase(lane, url)),
			headers,
		);
	} catch (error) {
		const mapped =
			error instanceof StudioDatabaseError
				? error
				: new StudioDatabaseError(
						"query_failed",
						"the database lane could not answer this request.",
					);
		respond(
			response,
			DATABASE_ERROR_STATUS[mapped.code],
			JSON.stringify({ code: mapped.code, message: mapped.message }),
			headers,
		);
	}
};
