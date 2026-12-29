import { getEnvVar } from "@senly/std-env";

import { isText } from "../validation";

export interface EnvironmentField {
	readonly name: string;
	readonly secret: boolean;
	readonly optional: boolean;
}

const field = <O extends boolean>(
	name: string,
	secret: boolean,
	optional: O,
) => {
	if (!isText(name) || !/^[A-Z][A-Z0-9_]*$/.test(name))
		throw new TypeError("Expected an environment variable name.");
	return Object.freeze({ name, secret, optional });
};

export const env = {
	secret: (name: string) => field(name, true, false),
	required: (name: string) => field(name, false, false),
	optional: (name: string) => field(name, false, true),
};

export type ProviderConfig = Readonly<Record<string, EnvironmentField>>;
export type ResolvedConfig<C extends ProviderConfig> = {
	readonly [K in keyof C]: C[K]["optional"] extends false
		? string
		: string | undefined;
};

export function configFields<C extends ProviderConfig>(
	fields: C | undefined,
): C {
	const descriptors: Record<string, EnvironmentField> = Object.create(null);
	for (const [key, entry] of Object.entries(fields ?? {})) {
		if (
			(entry.secret !== true && entry.secret !== false) ||
			(entry.optional !== true && entry.optional !== false)
		)
			throw new TypeError(
				"Define provider configuration with env.secret, env.required or env.optional.",
			);
		descriptors[key] = field(entry.name, entry.secret, entry.optional);
	}
	// SAFETY: Each descriptor retains its key, required status and variable name.
	return Object.freeze(descriptors) as C;
}

export function readConfig<C extends ProviderConfig>(
	fields: C,
	read: (name: string) => string | undefined = getEnvVar,
) {
	const values: Record<string, string | undefined> = Object.create(null);
	const missing: string[] = [];
	for (const [key, descriptor] of Object.entries(fields)) {
		const value = read(descriptor.name);
		values[key] = value?.trim() ? value : undefined;
		if (!values[key] && !descriptor.optional) missing.push(descriptor.name);
	}
	return {
		missing,
		resolve(): ResolvedConfig<C> {
			if (missing.length)
				throw new Error(
					`Missing provider environment variables: ${missing.join(", ")}`,
				);
			// SAFETY: Every required field was read and checked above.
			return Object.freeze(values) as ResolvedConfig<C>;
		},
	};
}
