import { buildHandshake, refuseOutsideDevelopment } from "./server/handshake";
import {
	billingTimeZoneOf,
	createStudioLanes,
	resolveApiVersion,
	testClocksEnabled,
} from "./server/lanes";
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
	instance: unknown;
	token: string;
	appName?: string;
	readOnly?: boolean;
}

const NO_ASSETS: StaticAssets = {
	root: "",
	serve: async () => ({
		status: 404,
		headers: { "content-type": "text/plain; charset=utf-8" },
		body: "not found",
	}),
};

export const createStudioHandler = (
	options: StudioHandlerOptions,
): ((request: StudioRequest, response: StudioResponse) => Promise<void>) => {
	// SAFETY: callers pass a Senly instance created by createSenly, which exposes options and optional $schema/$context/$api/$queues matching StudioInstance.
	const instance = options.instance as StudioInstance;
	const apiVersion = resolveApiVersion(instance);
	const nodeEnv = process.env.NODE_ENV;
	refuseOutsideDevelopment(nodeEnv);
	const readOnly = options.readOnly ?? false;
	const appName = options.appName ?? instance.options.appName ?? "Senly";
	const lanes = createStudioLanes({
		environment: "development",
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
			nodeEnv,
			readOnly,
			testClocks: testClocksEnabled(instance),
			billingTimeZone: billingTimeZoneOf(instance),
		}),
		database: lanes.database,
		domain: lanes.domain,
		system: lanes.system.routes,
		jobs: lanes.jobs,
		journal: null,
		reference: lanes.reference,
		referenceAssets: NO_ASSETS,
		shellAssets: NO_ASSETS,
	};
	return (request, response) => handleStudioRequest(request, response, ctx);
};
