import { SenlyError } from "@senly/errors";
import * as z from "zod";

import type { SenlyAnyPlugin, SenlyPluginCallbackIntake } from "./types";

const pluginRelaySchema = z.strictObject({
	allowedIps: z.array(z.union([z.ipv4(), z.ipv6()])).min(1),
	responseBody: z.string(),
	label: z.string().trim().min(1).optional(),
}) satisfies z.ZodType<NonNullable<SenlyPluginCallbackIntake["relay"]>>;

export type ResolvedPluginCallbackIntake = SenlyPluginCallbackIntake & {
	readonly pluginId: string;
};

const hasUnsafePathChars = (value: string): boolean => {
	if (/[\s?#\\:]/.test(value)) return true;
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
};

export const normalizePluginCallbackIntakePath = (path: string): string => {
	if (
		path.length === 0 ||
		path.startsWith("/") ||
		path.endsWith("/") ||
		hasUnsafePathChars(path)
	) {
		throw new SenlyError(
			`Invalid plugin callback intake path '${path}'. Expected a relative path without leading/trailing slashes, scheme colons, query strings, fragments, control characters, or whitespace.`,
		);
	}

	for (const segment of path.split("/")) {
		let decoded = segment;
		try {
			decoded = decodeURIComponent(segment);
		} catch {
			throw new SenlyError(
				`Invalid plugin callback intake path '${path}'. Malformed percent-encoding in path segment.`,
			);
		}
		if (
			segment.length === 0 ||
			segment === "." ||
			segment === ".." ||
			decoded === "." ||
			decoded === ".." ||
			decoded.includes("/") ||
			hasUnsafePathChars(decoded)
		) {
			throw new SenlyError(
				`Invalid plugin callback intake path '${path}'. Relative, empty, or unsafe path segments are not allowed.`,
			);
		}
	}

	return path;
};

export type PluginCallbackIntakeInspection = {
	readonly entries: readonly ResolvedPluginCallbackIntake[];
	readonly diagnostics: readonly string[];
};

export const inspectPluginCallbackIntake = (
	plugins: readonly SenlyAnyPlugin[] | undefined,
	options?: { readonly coreCallbackPaths?: ReadonlySet<string> | undefined },
): PluginCallbackIntakeInspection => {
	if (!plugins || plugins.length === 0) {
		return { entries: [], diagnostics: [] };
	}

	const entries: ResolvedPluginCallbackIntake[] = [];
	const diagnostics: string[] = [];
	const owners = new Map<string, string>();
	const coreCallbackPaths = options?.coreCallbackPaths;

	for (const plugin of plugins) {
		for (const entry of plugin.callbackIntake ?? []) {
			let path: string;
			try {
				path = normalizePluginCallbackIntakePath(entry.path);
			} catch (error) {
				diagnostics.push(
					`[${plugin.id}] ${error instanceof Error ? error.message : String(error)}`,
				);
				continue;
			}

			if (entry.verifyVia !== "payout" && entry.verifyVia !== "collect") {
				diagnostics.push(
					`[${plugin.id}] Invalid callbackIntake verifier '${String(entry.verifyVia)}' for '${path}'.`,
				);
				continue;
			}

			if (
				coreCallbackPaths &&
				(coreCallbackPaths.has(path) || coreCallbackPaths.has(`/${path}`))
			) {
				diagnostics.push(
					`[${plugin.id}] Callback intake path '${path}' conflicts with a core callback path.`,
				);
				continue;
			}

			const relay = pluginRelaySchema.optional().safeParse(entry.relay);
			if (!relay.success) {
				diagnostics.push(
					`[${plugin.id}] Invalid relay policy for '${path}'. Supply callback source IP addresses and a response body.`,
				);
				continue;
			}

			const owner = owners.get(path);
			if (owner !== undefined) {
				diagnostics.push(
					owner === plugin.id
						? `[${plugin.id}] Duplicate callbackIntake path '${path}'.`
						: `[${plugin.id}] Callback intake path '${path}' already belongs to plugin '${owner}'.`,
				);
				continue;
			}

			owners.set(path, plugin.id);
			entries.push({
				pluginId: plugin.id,
				path,
				verifyVia: entry.verifyVia,
				...(relay.data && { relay: relay.data }),
			});
		}
	}

	return { entries, diagnostics };
};

export const collectPluginCallbackIntake = (
	plugins: readonly SenlyAnyPlugin[] | undefined,
): readonly ResolvedPluginCallbackIntake[] => {
	const { entries, diagnostics } = inspectPluginCallbackIntake(plugins);
	if (diagnostics.length > 0) {
		throw new SenlyError(diagnostics[0]!);
	}
	return entries;
};

export const collectPluginCallbackIntakePaths = (
	plugins: readonly SenlyAnyPlugin[] | undefined,
): readonly string[] =>
	collectPluginCallbackIntake(plugins).map((entry) => entry.path);
