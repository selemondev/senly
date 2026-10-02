/** Shared by the connector routes and the reference SPA, so it holds only types and constants. */
import type { OpenApiDocument } from "@senly/core/openapi";

export type { OpenApiDocument } from "@senly/core/openapi";

export const REFERENCE_LANE_BASE = "/api/studio/reference";

/** Path the connector mounts the reference SPA's built assets under. */
export const REFERENCE_APP_BASE = "/reference";

export const REFERENCE_VERSION_PARAM = "version";

/** `current` is the version the booted instance pins, and is always one of `versions`. */
export type ApiVersionList = {
	versions: string[];
	current: string;
};

/** What `GET /api/studio/reference/schema?version=<date>` answers. */
export type ReferenceSchema = OpenApiDocument;
