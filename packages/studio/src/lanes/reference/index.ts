/**
 * The connector's reference lane: one object per connector run that owns the
 * generated OpenAPI documents behind the API Reference surface.
 *
 * Generation is delegated wholesale to `@senly/core/openapi`, which walks the
 * booted instance's endpoint tree and resolves every request/response schema
 * through the version registry. This lane adds exactly three things the wire
 * needs: version validation with a typed error, a per-version cache for the
 * connector run, and degradation — an app whose `$context` never resolves must
 * answer `no_reference` here, never take the connector down with it.
 */
import { buildOpenApiDocument, listApiVersions } from "@senly/core/openapi";
import type { OpenApiDocument } from "@senly/core/openapi";

import type { ApiVersionList } from "./contract";
import { StudioReferenceError, toReferenceError } from "./errors";

/**
 * What the generator needs from the booted instance. Derived from the
 * generator's own signature so the two cannot drift: studio never re-declares
 * the shape of a `PaymentContext`.
 */
export type ReferenceContext = Parameters<
	typeof buildOpenApiDocument
>[0]["ctx"];

/**
 * The lane's one dependency: document generation and the version registry
 * behind it. Defaults to `@senly/core/openapi`; injectable so the lane's own
 * caching and validation can be exercised against a registry with more than
 * one version in it, which the real registry does not have yet.
 */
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
	/**
	 * The api version the booted instance pins. Reported as the version list's
	 * `current`, so the reference opens on the document that matches what this
	 * instance actually serves rather than on the registry's newest entry.
	 * Ignored when it is not a registered version.
	 */
	pinnedVersion?: string | undefined;
	/** Playground server url; defaults to the instance's own baseURL. */
	serverUrl?: string | undefined;
};

export type ReferenceLane = {
	/** Registered api versions, plus the one the reference opens on. */
	versions(): ApiVersionList;
	/**
	 * The document for `version`, generated once per connector run.
	 *
	 * @throws StudioReferenceError `invalid_version` for a version the schema
	 * registry does not know.
	 */
	schema(version?: string): Promise<OpenApiDocument>;
	/** Drop every cached document; the next read regenerates. */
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
	/**
	 * The booted instance's `$context`. Passed as a promise because studio
	 * resolves the instance module before its context settles, and because a
	 * context that never boots must degrade to a lane error.
	 */
	ctxPromise: Promise<ReferenceContext>;
	options?: ReferenceLaneOptions | undefined;
	/** Defaults to `@senly/core/openapi`. */
	generator?: ReferenceGenerator | undefined;
}): ReferenceLane => {
	// Fold the rejection into a value the moment the lane is built: an app
	// that cannot boot its context would otherwise leave an unhandled
	// rejection behind and kill the connector process before any request
	// arrives.
	const settled: Promise<ContextResult> = input.ctxPromise.then(
		(ctx): ContextResult => ({ ok: true, ctx }),
		(error): ContextResult => ({ ok: false, reason: firstLine(error) }),
	);

	const generator = input.generator ?? CORE_GENERATOR;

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
		// A failed generation must not stick: the next request regenerates
		// instead of replaying the failure for the connector's lifetime. A
		// refresh() between start and failure swaps the cache, so only the
		// entry this call created is cleared.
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
		refresh: () => {
			documents = {};
		},
	};
};

export type { ApiVersionList, OpenApiDocument } from "./contract";
export { REFERENCE_LANE_BASE } from "./contract";
export { REFERENCE_ERROR_STATUS, StudioReferenceError } from "./errors";
export type { ReferenceErrorCode } from "./errors";
