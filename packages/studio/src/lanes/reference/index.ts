import { buildOpenApiDocument, listApiVersions } from "@senly/core/openapi";
import type { OpenApiDocument } from "@senly/core/openapi";
import { playgroundToken } from "@senly/core/security";

import type { ApiVersionList, ReferencePlayground } from "./contract";
import { StudioReferenceError, toReferenceError } from "./errors";

export type ReferenceContext = Parameters<
	typeof buildOpenApiDocument
>[0]["ctx"];

export type ReferenceGenerator = {
	build(input: {
		ctx: ReferenceContext;
		version: string;
		serverUrl?: string | undefined;
	}): Promise<OpenApiDocument>;
	versions(): ApiVersionList;
};

const CORE_GENERATOR: ReferenceGenerator = {
	build: buildOpenApiDocument,
	versions: listApiVersions,
};

export type ReferenceLaneOptions = {
	pinnedVersion?: string | undefined;
	serverUrl?: string | undefined;
	readOnly?: boolean | undefined;
};

export type ReferenceLane = {
	versions(): ApiVersionList;
	schema(version?: string): Promise<OpenApiDocument>;
	playground(): Promise<ReferencePlayground>;
	refresh(): void;
};

type ContextResult =
	| { ok: true; ctx: ReferenceContext }
	| { ok: false; reason: string };

const firstLine = (cause: unknown): string => {
	const raw =
		cause instanceof Error ? cause.message : String(cause ?? "unknown error");
	return raw.split("\n")[0]?.trim() ?? "unknown error";
};

export const createReferenceLane = (input: {
	ctxPromise: Promise<ReferenceContext>;
	options?: ReferenceLaneOptions | undefined;
	generator?: ReferenceGenerator | undefined;
	now?: (() => Date) | undefined;
}): ReferenceLane => {
	const settled: Promise<ContextResult> = input.ctxPromise.then(
		(ctx): ContextResult => ({ ok: true, ctx }),
		(error): ContextResult => ({ ok: false, reason: firstLine(error) }),
	);

	const generator = input.generator ?? CORE_GENERATOR;
	const now = input.now ?? (() => new Date());

	const versions = (): ApiVersionList => {
		const registry = generator.versions();
		const pinned = input.options?.pinnedVersion;
		return {
			versions: registry.versions,
			current:
				pinned !== undefined && registry.versions.includes(pinned)
					? pinned
					: registry.current,
		};
	};

	const resolveVersion = (requested?: string): string => {
		const list = versions();
		const wanted = requested ?? list.current;
		if (!list.versions.includes(wanted)) {
			throw new StudioReferenceError(
				"invalid_version",
				`"${wanted}" is not a registered api version. Registered: ${list.versions.join(", ")}.`,
			);
		}
		return wanted;
	};

	let documents: Record<string, Promise<OpenApiDocument> | undefined> = {};

	const generate = (version: string): Promise<OpenApiDocument> => {
		const owner = documents;
		const pending = (async () => {
			const context = await settled;
			if (!context.ok) {
				throw new StudioReferenceError(
					"no_reference",
					`the instance's context never booted, so no reference can be generated: ${context.reason}`,
				);
			}
			try {
				return await generator.build({
					ctx: context.ctx,
					version,
					serverUrl: input.options?.serverUrl,
				});
			} catch (error) {
				throw toReferenceError(error);
			}
		})();
		owner[version] = pending;
		pending.catch(() => {
			if (owner[version] === pending) owner[version] = undefined;
		});
		return pending;
	};

	return {
		versions,
		schema: async (version) => {
			const wanted = resolveVersion(version);
			return documents[wanted] ?? generate(wanted);
		},
		playground: async () => {
			const context = await settled;
			if (!context.ok || !context.ctx.secret || input.options?.readOnly) {
				return { authorization: null, expiresAt: null };
			}
			const issued = playgroundToken(context.ctx.secret, now());
			return {
				authorization: `Bearer ${issued.token}`,
				expiresAt: issued.expiresAt.getTime(),
			};
		},
		refresh: () => {
			documents = {};
		},
	};
};

export type {
	ApiVersionList,
	OpenApiDocument,
	ReferencePlayground,
} from "./contract";
export { REFERENCE_LANE_BASE } from "./contract";
export { REFERENCE_ERROR_STATUS, StudioReferenceError } from "./errors";
export type { ReferenceErrorCode } from "./errors";
