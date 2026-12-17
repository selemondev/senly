import type { OpenApiDocument } from "@senly/core/openapi";

export type { OpenApiDocument } from "@senly/core/openapi";

export const REFERENCE_LANE_BASE = "/api/studio/reference";

export const REFERENCE_APP_BASE = "/reference";

export const REFERENCE_VERSION_PARAM = "version";

export const REFERENCE_PROXY_URL_PARAM = "url";

export type ApiVersionList = {
	versions: string[];
	current: string;
};

export type ReferenceSchema = OpenApiDocument;

export type ReferencePlayground = {
	authorization: string | null;
	expiresAt: number | null;
};
