// Node-free entry: runs Studio's router and lanes on any transport that implements StudioRequest and
// StudioResponse, such as the in-browser docs demo. Only the database lane and the token guard need
// `node:crypto`, which a browser bundle must alias.
import { buildHandshake } from "./server/handshake";
import { createStudioLanes, resolveApiVersion } from "./server/lanes";
import type { StudioInstance } from "./server/lanes";
import { handleStudioRequest } from "./server/router";
import type { StudioRouterContext } from "./server/router";
import { createStudioGuard } from "./server/security";
import type { StaticAssets } from "./server/static";
import type { StudioRequest, StudioResponse } from "./server/transport";
import { CONNECTOR_VERSION } from "./version";

export type {
	StudioHeaders,
	StudioRequest,
	StudioResponse,
} from "./server/transport";

export interface StudioHandlerOptions {
	/** A booted Senly instance, as `createSenly` returns it; typed loosely because its core may differ from studio's. */
	instance: unknown;
	/** The value every API request must carry in `x-studio-token`. */
	token: string;
	/** Defaults to the instance's `options.appName`, then "Senly". */
	appName?: string;
	/** Defaults to false, so the domain lane and the SQL console accept writes. */
	readOnly?: boolean;
}

// Only the connector serves the shell and reference bundles; here those paths answer 404.
const NO_ASSETS: StaticAssets = {
	root: "",
	serve: async () => ({
		status: 404,
		headers: { "content-type": "text/plain; charset=utf-8" },
		body: "not found",
	}),
};

/**
 * Builds the four lanes once and returns Studio's request handler. Requests must not carry an
 * `Origin` header, since no origin is allowlisted for an in-process transport. The returned promise
 * settles once the request is answered; an event stream counts as answered when it opens.
 */
export const createStudioHandler = (
	options: StudioHandlerOptions,
): ((request: StudioRequest, response: StudioResponse) => Promise<void>) => {
	// SAFETY: the caller hands over a `createSenly` instance; every field read off it is optional or checked.
	const instance = options.instance as StudioInstance;
	const apiVersion = resolveApiVersion(instance);
	const readOnly = options.readOnly ?? false;
	const appName = options.appName ?? instance.options.appName ?? "Senly";
	const lanes = createStudioLanes({
		instance,
		apiVersion,
		readOnly,
		source: `"${appName}"`,
	});
	const allowedOrigins: string[] = [];
	const ctx: StudioRouterContext = {
		guard: createStudioGuard(options.token, allowedOrigins),
		allowedOrigins,
		handshake: buildHandshake({
			connectorVersion: CONNECTOR_VERSION,
			apiVersion,
			appName,
			nodeEnv: "development",
			readOnly,
		}),
		database: lanes.database,
		domain: lanes.domain,
		system: lanes.system.routes,
		journal: null,
		reference: lanes.reference,
		referenceAssets: NO_ASSETS,
		shellAssets: NO_ASSETS,
	};
	return (request, response) => handleStudioRequest(request, response, ctx);
};
