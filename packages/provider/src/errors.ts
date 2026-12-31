import {
	type PaymentErrorDefinition,
	type ProviderErrors as PaymentErrorCatalog,
	providerPaymentError,
} from "@senly/errors";
import {
	type AgentGuidance,
	ERROR_TYPE,
	PROVIDER_ERROR_OPERATIONS,
	type ProviderErrorOperation,
	readAgentGuidance,
} from "@senly/shared";

import { validateProviderKey } from "./callbacks/routes";
import { isText } from "./validation";

export type ProviderOperation = ProviderErrorOperation;

export type ProviderError<Id extends string = string> = Readonly<
	Pick<PaymentErrorDefinition, "code" | "message" | "action"> &
		Partial<PaymentErrorDefinition>
> & {
	readonly providerId?: Id;
};

export interface ResolvedProviderError extends ProviderError {
	readonly providerCode?: string;
}

export interface ProviderErrors<Id extends string = string> {
	readonly codes?: Readonly<
		Record<ProviderOperation, ReadonlyMap<string, string>>
	>;
	readonly providerId: Id;
	resolve(
		operation: ProviderOperation,
		providerCode: string | number,
	): ProviderError<Id> | undefined;
}

type ErrorFields = { -readonly [K in keyof ProviderError]: ProviderError[K] };

type Definition<Id extends string = string> = ProviderError<Id> & {
	readonly match?: Partial<
		Record<ProviderOperation, readonly (string | number)[]>
	>;
};
type Definitions<Id extends string = string> = Record<string, Definition<Id>>;
type Whitespace = " " | "\t" | "\n" | "\r";
type Trim<S extends string> = S extends
	| `${Whitespace}${infer Rest}`
	| `${infer Rest}${Whitespace}`
	? Trim<Rest>
	: S;

type IsUnion<T, All = T> = T extends All
	? [All] extends [T]
		? false
		: true
	: never;
type LiteralCode<T> = string extends T
	? never
	: number extends T
		? never
		: true extends IsUnion<T>
			? never
			: T extends string | number
				? `${T}`
				: never;

type AliasOwners<A> = {
	[I in keyof A & `${number}` as Trim<LiteralCode<A[I]>>]: I;
};
type Duplicates<Owners> = {
	[Code in keyof Owners]: true extends IsUnion<Owners[Code]> ? Code : never;
}[keyof Owners];

type CheckedMatch<M> = {
	[Op in keyof M]: Op extends ProviderOperation
		? M[Op] extends readonly []
			? never
			: "" extends keyof AliasOwners<M[Op]>
				? never
				: [Duplicates<AliasOwners<M[Op]>>] extends [never]
					? unknown
					: never
		: never;
};
type MatchKeys<M> = {
	[
		K in keyof M & ProviderOperation
	]: `${K}:${keyof AliasOwners<M[K]> & string}`;
}[keyof M & ProviderOperation];

type CatalogOwners<D extends Definitions> = {
	[
		K in keyof D & string as
			| `code:${LiteralCode<D[K]["code"]>}`
			| (D[K] extends { match: infer M } ? MatchKeys<M> : never)
	]: K;
};
type CheckedCatalog<D extends Definitions> = string extends keyof D
	? unknown
	: [Duplicates<CatalogOwners<D>>] extends [never]
		? {
				[K in keyof D]: D[K] extends { match: infer M }
					? { match: CheckedMatch<M> }
					: unknown;
			}
		: `Duplicate provider mapping: ${Duplicates<CatalogOwners<D>> & string}`;

type Overrides = Partial<Pick<ProviderError, "message" | "statusCode">>;

export type ProviderErrorFactories<
	Id extends string,
	D extends Definitions,
> = ProviderErrors<Id> & {
	readonly apiGuidance: Readonly<
		Record<
			string,
			{
				readonly action: string;
				readonly agent: Readonly<AgentGuidance>;
			}
		>
	>;
	readonly codes: Readonly<
		Record<ProviderOperation, ReadonlyMap<string, D[keyof D]["code"]>>
	>;
} & {
	readonly [K in keyof D]: (overrides?: Overrides) => ProviderError<Id> &
		Readonly<
			Pick<D[K], Exclude<keyof D[K] & keyof ProviderError, keyof Overrides>>
		> & {
			readonly providerId: Id;
		};
};

function readError(
	input: ProviderError,
	providerId = input.providerId,
	overrides?: Overrides,
): ProviderError {
	const { code, action, customerMessage, type, agent, url } = input;
	if (input.providerId !== undefined && input.providerId !== providerId)
		throw new TypeError(
			`Error "${code}" belongs to provider "${input.providerId}", expected "${providerId}".`,
		);
	const message = overrides?.message ?? input.message;
	const statusCode = overrides?.statusCode ?? input.statusCode;
	if (!isText(code) || !isText(message) || !isText(action))
		throw new TypeError("Expected an error code, message and action.");
	if (customerMessage !== undefined && !isText(customerMessage))
		throw new TypeError("Expected a customer message.");
	if (type !== undefined && !Object.values(ERROR_TYPE).includes(type))
		throw new TypeError("Invalid provider error type.");
	if (url !== undefined && !isText(url))
		throw new TypeError("Expected an error documentation URL.");
	if (
		statusCode !== undefined &&
		(!Number.isInteger(statusCode) || statusCode < 400 || statusCode > 599)
	)
		throw new TypeError("Expected an HTTP error status from 400 to 599.");
	if (providerId !== undefined) validateProviderKey(providerId);
	const error: ErrorFields = {
		code,
		message,
		action,
	};
	if (statusCode !== undefined) error.statusCode = statusCode;
	if (providerId !== undefined) error.providerId = providerId;
	if (customerMessage !== undefined) error.customerMessage = customerMessage;
	if (type !== undefined) error.type = type;
	if (agent !== undefined) {
		const guidance = readAgentGuidance(agent);
		if (!guidance) throw new TypeError("Invalid provider retry guidance.");
		error.agent = guidance;
	}
	if (url !== undefined) error.url = url;
	return Object.freeze(error);
}

function resultCode(value: string | number) {
	if (Number.isSafeInteger(value)) return String(value);
	if (!isText(value)) throw new TypeError("Expected a provider result code.");
	return value.trim();
}

function readonlyCodes(
	entries: Map<string, string>,
): ReadonlyMap<string, string> {
	const view: ReadonlyMap<string, string> = {
		size: entries.size,
		get: (key) => entries.get(key),
		has: (key) => entries.has(key),
		keys: () => entries.keys(),
		values: () => entries.values(),
		entries: () => entries.entries(),
		[Symbol.iterator]: () => entries[Symbol.iterator](),
		forEach(callback, receiver) {
			for (const [key, value] of entries)
				callback.call(receiver, value, key, view);
		},
	};
	return Object.freeze(view);
}

/** Defines one reusable payment refusal. */
export function defineProviderError<const E extends ProviderError>(
	error: E & { match?: never },
): Readonly<Pick<E, keyof E & keyof ProviderError>>;
/** Creates a provider's error catalog and named factories from the same definitions. */
export function defineProviderError<
	const Id extends string,
	const D extends Definitions<NoInfer<Id>>,
>(
	providerId: Id,
	definitions: D &
		CheckedCatalog<NoInfer<D>> & {
			providerId?: never;
			resolve?: never;
			codes?: never;
			apiGuidance?: never;
		},
	options?: { fallback: NoInfer<keyof D & string> },
): ProviderErrorFactories<Id, D>;
export function defineProviderError(
	...args: [ProviderError] | [string, Definitions, { fallback: string }?]
): ProviderError | ProviderErrors {
	if (args.length === 1) {
		if ("match" in args[0] && args[0].match !== undefined)
			throw new TypeError("Declare result codes in a provider error catalog.");
		return readError(args[0]);
	}
	const [providerId, definitions, options] = args;
	validateProviderKey(providerId);
	const codes = {
		collect: new Map<string, string>(),
		refund: new Map<string, string>(),
		payout: new Map<string, string>(),
		balance: new Map<string, string>(),
	} satisfies Record<ProviderOperation, Map<string, string>>;
	const byCode = new Map<string, ProviderError>();
	let fallback: ProviderError | undefined;
	const factories = Object.entries(definitions).map(([name, definition]) => {
		if (
			name === "resolve" ||
			name === "providerId" ||
			name === "codes" ||
			name === "apiGuidance"
		)
			throw new TypeError(`Reserved error name "${name}".`);
		const error = readError(definition, providerId);
		if (byCode.has(error.code))
			throw new TypeError(`Duplicate provider error code "${error.code}".`);
		byCode.set(error.code, error);
		if (options?.fallback === name) fallback = error;
		for (const [key, values] of Object.entries(definition.match ?? {})) {
			const operation = PROVIDER_ERROR_OPERATIONS.find((name) => name === key);
			if (!operation || !Array.isArray(values) || !values.length)
				throw new TypeError(`Invalid result codes for "${key}".`);
			for (const value of values) {
				const code = resultCode(value);
				if (codes[operation].has(code))
					throw new TypeError(
						`Duplicate provider result code "${operation}:${code}".`,
					);
				codes[operation].set(code, error.code);
			}
		}
		return [
			name,
			(overrides?: Overrides) =>
				overrides ? readError(error, providerId, overrides) : error,
		] as const;
	});
	if (options && !fallback)
		throw new TypeError("Unknown provider error fallback.");
	return Object.freeze({
		...Object.fromEntries(factories),
		apiGuidance: Object.freeze(
			Object.fromEntries(
				Array.from(byCode.values()).flatMap(({ code, action, agent }) =>
					agent ? [[code, Object.freeze({ action, agent })] as const] : [],
				),
			),
		),
		codes: Object.freeze({
			collect: readonlyCodes(codes.collect),
			refund: readonlyCodes(codes.refund),
			payout: readonlyCodes(codes.payout),
			balance: readonlyCodes(codes.balance),
		}),
		providerId,
		resolve(operation: ProviderOperation, code: string | number) {
			const mapped = codes[operation].get(resultCode(code));
			return mapped === undefined ? fallback : byCode.get(mapped);
		},
	});
}

export function errorResolver(
	providerId: string,
	errors?: PaymentErrorCatalog | ProviderErrors,
	networkName = providerId,
): (
	operation: ProviderOperation,
	code: string | number,
) => ResolvedProviderError | undefined {
	if (errors === undefined) return () => undefined;
	if (!("resolve" in errors)) {
		if (!isText(errors.fallback) || !errors.codes)
			throw new TypeError(
				`Expected an error catalog for provider "${providerId}".`,
			);
		const source = { networkName, errors };
		return (operation, code) => {
			const { definition, error, unmapped } = providerPaymentError(
				operation,
				code,
				new Date(),
				source,
			);
			return Object.freeze({
				...definition,
				providerId,
				...(!unmapped &&
					error.provider_code !== null && {
						providerCode: error.provider_code,
					}),
			});
		};
	}
	if (errors.providerId !== providerId || !(errors.resolve instanceof Function))
		throw new TypeError(
			`Expected an error catalog for provider "${providerId}".`,
		);
	return (operation: ProviderOperation, code: string | number) => {
		const providerCode = resultCode(code);
		const error = errors.resolve(operation, providerCode);
		if (!error) return;
		const resolved = readError(error, providerId);
		return errors.codes?.[operation].get(providerCode) === resolved.code
			? Object.freeze({ ...resolved, providerCode })
			: resolved;
	};
}
