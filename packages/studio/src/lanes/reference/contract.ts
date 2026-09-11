/**
 * Wire contract for the reference lane (the API Reference surface): the list
 * of documented api versions, and the OpenAPI document for one of them.
 *
 * Imported by BOTH the connector routes and the reference SPA, so this module
 * stays free of node/browser APIs — types and constants only. The document
 * type itself is owned by `@senly/core/openapi`, which generates it; this lane
 * only carries it across the wire.
 */
import type { OpenApiDocument } from "@senly/core/openapi";

export type { OpenApiDocument } from "@senly/core/openapi";

export const REFERENCE_LANE_BASE = "/api/studio/reference";

/** Path the connector mounts the reference SPA's built assets under. */
export const REFERENCE_APP_BASE = "/reference";

/** Query parameter that selects which version's document to generate. */
export const REFERENCE_VERSION_PARAM = "version";

/**
 * What `GET /api/studio/reference/versions` answers.
 *
 * `current` is the version the reference opens on: the version the booted
 * instance pins, which is what its runtime actually serves. It is always a
 * member of `versions`.
 */
export type ApiVersionList = {
	versions: string[];
	current: string;
};

/** What `GET /api/studio/reference/schema?version=<date>` answers. */
export type ReferenceSchema = OpenApiDocument;
