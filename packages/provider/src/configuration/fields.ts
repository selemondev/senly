import { getEnvVar } from "@senly/std-env";

import type { ProviderMode } from "../contract";
import { isText } from "../validation";
import type { VariableIssue } from "./catalog";

export class ProviderConfigError extends TypeError {
	readonly invalidVariable: Extract<
		VariableIssue,
		{ type: "invalid_variable" }
	>;
	constructor(variable: string, fix: string) {
		super(fix);
		this.invalidVariable = {
			type: "invalid_variable",
			code: "PROVIDER_CONFIG_INVALID",
			variable,
			fix,
		};
	}
}

export interface FieldRule {
	readonly accepts: (value: string, mode?: ProviderMode) => boolean;
	readonly errorMessage: string;
}

export interface EnvironmentField {
	readonly name: string;
	readonly secret: boolean;
	readonly optional: boolean;
}

function fieldRule(rule: FieldRule): FieldRule {
	if (!(rule?.accepts instanceof Function) || !isText(rule.errorMessage))
		throw new TypeError("Expected a field check and a configuration message.");
	return Object.freeze({
		accepts: rule.accepts,
		errorMessage: rule.errorMessage,
	});
}

const field = <O extends boolean>(
	name: string,
	secret: boolean,
	optional: O,
	rule?: FieldRule,
) => {
	if (!isText(name) || !/^[A-Z][A-Z0-9_]*$/.test(name))
		throw new TypeError("Expected an environment variable name.");
	return Object.freeze({
		name,
		secret,
		optional,
		...(rule !== undefined && { rule: fieldRule(rule) }),
	});
};

export const env = {
	secret: (name: string, rule?: FieldRule) => field(name, true, false, rule),
	required: (name: string, rule?: FieldRule) => field(name, false, false, rule),
	optional: (name: string, rule?: FieldRule) => field(name, false, true, rule),
};

export type ProviderConfig = Readonly<Record<string, EnvironmentField>>;
type Fields = Readonly<
	Record<string, EnvironmentField & { readonly rule?: FieldRule }>
>;
type Values<C extends ProviderConfig> = {
	readonly [K in keyof C]: C[K]["optional"] extends false
		? string
		: string | undefined;
};

export function configFields(fields: ProviderConfig): ProviderConfig {
	const descriptors: Record<string, EnvironmentField> = Object.create(null);
	for (const [key, entry] of Object.entries(fields)) {
		if (
			(entry.secret !== true && entry.secret !== false) ||
			(entry.optional !== true && entry.optional !== false)
		)
			throw new TypeError(
				"Define provider configuration with env.secret, env.required or env.optional.",
			);
		descriptors[key] = field(entry.name, entry.secret, entry.optional);
	}
	return Object.freeze(descriptors);
}

type ReadEnv = (name: string) => string | undefined;

const definition = Symbol.for("@senly/provider.env");

export interface DefinedEnv<T> {
	readonly [definition]: true;
	readonly fields: ProviderConfig;
	read(
		readEnv?: ReadEnv,
		mode?: ProviderMode,
	): {
		readonly missing: readonly string[];
		resolve(): T;
	};
}

export type EnvInput = Fields | DefinedEnv<unknown>;
export type ResolvedConfig<C extends EnvInput> =
	C extends DefinedEnv<infer T>
		? T
		: C extends ProviderConfig
			? Values<C>
			: never;

function synchronous<T>(value: T) {
	if (
		value instanceof Object &&
		"then" in value &&
		value.then instanceof Function
	) {
		void Promise.resolve(value).catch(() => {});
		throw new TypeError("Provider configuration checks must be synchronous.");
	}
	return value;
}

export function defineEnv<const C extends Fields>(
	fields: C,
): DefinedEnv<Values<C>>;
export function defineEnv<const C extends Fields, T extends object>(
	fields: C,
	parse: (values: Values<C>, mode?: ProviderMode) => T & { then?: never },
): DefinedEnv<T>;
export function defineEnv<C extends Fields>(
	fields: C,
	parse?: (values: Values<C>, mode?: ProviderMode) => object,
): DefinedEnv<object> {
	const descriptors = configFields(fields);
	const entries = Object.entries(descriptors);
	const checks = entries.flatMap(([key, { name }]) => {
		const rule = fields[key]?.rule;
		return rule === undefined ? [] : [{ key, name, ...fieldRule(rule) }];
	});
	return Object.freeze({
		[definition]: true as const,
		fields: descriptors,
		read(readEnv: ReadEnv = getEnvVar, mode?: ProviderMode) {
			const values: Record<string, string | undefined> = Object.create(null);
			const missing: string[] = [];
			for (const [key, descriptor] of entries) {
				const value = readEnv(descriptor.name);
				values[key] = value?.trim() ? value : undefined;
				if (!values[key] && !descriptor.optional) missing.push(descriptor.name);
			}
			return {
				missing: Object.freeze(missing),
				resolve() {
					if (missing.length)
						throw new Error(
							`Missing provider environment variables: ${missing.join(", ")}`,
						);
					for (const { key, name, accepts, errorMessage } of checks) {
						const value = values[key];
						if (
							value !== undefined &&
							synchronous(accepts(value, mode)) !== true
						)
							throw new ProviderConfigError(name, errorMessage);
					}
					// SAFETY: Every required field was read and checked above.
					const raw = Object.freeze(values) as Values<C>;
					return parse ? synchronous(parse(raw, mode)) : raw;
				},
			};
		},
	});
}

export function providerEnv<C extends EnvInput>(
	config?: C,
): DefinedEnv<ResolvedConfig<C>>;
export function providerEnv(config?: EnvInput): DefinedEnv<unknown> {
	if (config && definition in config) return config;
	return defineEnv(config ?? {});
}
