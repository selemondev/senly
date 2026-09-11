/** Controls key-based and value-based removal of sensitive log data. */
export interface RedactionConfig {
	enabled?: boolean;
	includeRawPayloads?: boolean;
	redactPhoneNumbers?: boolean;
	redactEmails?: boolean;
	redactValuePatterns?: boolean;
	keys?: string[];
	/** Maximum object traversal depth. Defaults to 32. */
	maxDepth?: number;
	/**
	 * Replaces the default phone patterns (E.164 + Kenyan MSISDN) so other
	 * countries' subscriber formats can be masked. Normalize with
	 * `ensureGlobalRegExp` (done automatically for `logger.redact` config).
	 */
	phonePatterns?: RegExp[];
	/** Additional value patterns; matches are replaced with "[redacted]". */
	patterns?: RegExp[];
}

/**
 * Value patterns must carry the `g` flag or String.replace only masks the
 * first match. Normalizing at config time removes that requirement from the
 * caller's side of the interface.
 */
export const ensureGlobalRegExp = (pattern: RegExp): RegExp =>
	pattern.global ? pattern : new RegExp(pattern.source, `${pattern.flags}g`);

const normalizeKey = (value: string): string =>
	value.toLowerCase().replace(/[^a-z0-9]/g, "");

const normalizedSet = (values: readonly string[]): Set<string> =>
	new Set(values.map(normalizeKey));

const DEFAULT_REDACTED_KEYS = normalizedSet([
	"authorization",
	"cookie",
	"set-cookie",
	"api_key",
	"apiKey",
	"access_token",
	"accessToken",
	"refresh_token",
	"refreshToken",
	"password",
	"secret",
	"signature",
	"token",
	"consumer_key",
	"consumerKey",
	"consumer_secret",
	"consumerSecret",
	"pass_key",
	"passKey",
	"security_credential",
	"securityCredential",
	"webhook_secret",
	"webhookSecret",
]);

const PHONE_KEYS = normalizedSet([
	"phone",
	"phone_number",
	"phoneNumber",
	"msisdn",
	"normalized_msisdn",
	"normalizedMsisdn",
]);

const EMAIL_KEYS = normalizedSet(["email", "customer_email", "customerEmail"]);

const RAW_PAYLOAD_KEYS = normalizedSet([
	"raw",
	"payload",
	"raw_payload",
	"rawPayload",
	"callback",
]);

const BEARER_GUARD = /bearer/i;
const BEARER_PATTERN = /\bBearer\s+[\w.~+/=-]+/gi;
const JWT_PATTERN = /\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]+/g;
const CARD_CANDIDATE_PATTERN = /\b\d(?:[ -]?\d){12,18}\b/g;
const DEFAULT_PHONE_PATTERNS = [/\+\d{9,15}\b/g, /\b(?:254|0)7\d{8}\b/g];
const HAS_DIGIT = /\d/;

const passesLuhn = (digits: string): boolean => {
	let sum = 0;
	let double = false;
	for (let i = digits.length - 1; i >= 0; i--) {
		let digit = digits.charCodeAt(i) - 48;
		if (double) {
			digit *= 2;
			if (digit > 9) digit -= 9;
		}
		sum += digit;
		double = !double;
	}
	return sum % 10 === 0;
};

const maskTail = (value: string, keep: number) => `****${value.slice(-keep)}`;

export const redactStringValue = (
	value: string,
	config: RedactionConfig = {},
): string => {
	if (config.enabled === false || config.redactValuePatterns === false) {
		return value;
	}
	let result = value;

	if (BEARER_GUARD.test(result)) {
		result = result.replace(BEARER_PATTERN, "Bearer ***");
	}
	if (result.includes("eyJ")) {
		result = result.replace(JWT_PATTERN, "eyJ***.***");
	}
	if (HAS_DIGIT.test(result)) {
		result = result.replace(CARD_CANDIDATE_PATTERN, (match) => {
			const digits = match.replace(/[ -]/g, "");
			return passesLuhn(digits) ? maskTail(digits, 4) : match;
		});

		if (config.redactPhoneNumbers) {
			for (const pattern of config.phonePatterns ?? DEFAULT_PHONE_PATTERNS) {
				result = result.replace(ensureGlobalRegExp(pattern), (match) =>
					maskTail(match, 3),
				);
			}
		}
	}

	for (const pattern of config.patterns ?? []) {
		result = result.replace(ensureGlobalRegExp(pattern), "[redacted]");
	}

	return result;
};

const isExoticBuiltin = (value: Record<string, unknown>): boolean =>
	value instanceof Date ||
	value instanceof RegExp ||
	value instanceof Map ||
	value instanceof Set ||
	value instanceof WeakMap ||
	value instanceof WeakSet ||
	value instanceof ArrayBuffer ||
	value instanceof Promise ||
	ArrayBuffer.isView(value);

export const isRecordLike = (
	value: unknown,
): value is Record<string, unknown> =>
	Boolean(value) && typeof value === "object";

const isSensitiveKey = (
	key: string,
	config: RedactionConfig,
	extraKeys: ReadonlySet<string>,
): boolean => {
	const normalizedKey = normalizeKey(key);
	return (
		DEFAULT_REDACTED_KEYS.has(normalizedKey) ||
		extraKeys.has(normalizedKey) ||
		(config.redactPhoneNumbers && PHONE_KEYS.has(normalizedKey)) ||
		(config.redactEmails && EMAIL_KEYS.has(normalizedKey)) ||
		(config.includeRawPayloads !== true && RAW_PAYLOAD_KEYS.has(normalizedKey))
	);
};

const redactURL = (
	value: URL,
	config: RedactionConfig,
	extraKeys: ReadonlySet<string>,
): URL | string => {
	const next = new URL(value.toString());
	let changed = false;

	if (next.username || next.password) {
		next.username = "";
		next.password = "";
		changed = true;
	}

	for (const [key, entryValue] of next.searchParams) {
		const redacted = isSensitiveKey(key, config, extraKeys)
			? "[redacted]"
			: redactStringValue(entryValue, config);
		if (redacted !== entryValue) {
			next.searchParams.set(key, redacted);
			changed = true;
		}
	}

	const pathname = redactStringValue(next.pathname, config);
	const hash = redactStringValue(next.hash, config);
	if (pathname !== next.pathname) {
		next.pathname = pathname;
		changed = true;
	}
	if (hash !== next.hash) {
		next.hash = hash;
		changed = true;
	}

	return changed ? next.toString() : value;
};

// STRUCTURAL: the redaction walker over caller-supplied log fields, which are
// whatever the application chose to log — it descends through any value and
// hands back the same shape with sensitive parts replaced.
const redactValue = (
	value: unknown,
	config: RedactionConfig,
	extraKeys: ReadonlySet<string>,
	ancestors: WeakSet<object>,
	depth: number,
	maxDepth: number,
): unknown => {
	if (config.enabled === false) return value;
	if (typeof value === "string") return redactStringValue(value, config);
	if (!isRecordLike(value)) return value;
	if (depth >= maxDepth) return "[MaxDepth]";
	if (ancestors.has(value)) return "[Circular]";
	ancestors.add(value);

	try {
		if (typeof URL !== "undefined" && value instanceof URL) {
			return redactURL(value, config, extraKeys);
		}

		if (!(value instanceof Date)) {
			const toJSON = value.toJSON;
			if (typeof toJSON === "function") {
				const serialized = toJSON.call(value);
				if (serialized !== value) {
					return redactValue(
						serialized,
						config,
						extraKeys,
						ancestors,
						depth + 1,
						maxDepth,
					);
				}
			}
		}

		if (Array.isArray(value)) {
			let changed = false;
			const next = value.map((item) => {
				const redacted = redactValue(
					item,
					config,
					extraKeys,
					ancestors,
					depth + 1,
					maxDepth,
				);
				if (redacted !== item) changed = true;
				return redacted;
			});
			return changed ? next : value;
		}

		if (value instanceof Error) {
			return redactValue(
				{
					...(value as unknown as Record<string, unknown>),
					name: value.name,
					message: value.message,
					stack: value.stack,
					...(value.cause !== undefined ? { cause: value.cause } : {}),
				},
				config,
				extraKeys,
				ancestors,
				depth + 1,
				maxDepth,
			);
		}

		if (isExoticBuiltin(value)) return value;

		let changed = false;
		const entries = Object.entries(value).map(([key, entryValue]) => {
			if (isSensitiveKey(key, config, extraKeys)) {
				changed = true;
				return [key, "[redacted]"];
			}

			const redacted = redactValue(
				entryValue,
				config,
				extraKeys,
				ancestors,
				depth + 1,
				maxDepth,
			);
			if (redacted !== entryValue) changed = true;
			return [key, redacted];
		});

		return changed ? Object.fromEntries(entries) : value;
	} catch {
		return "[Unserializable]";
	} finally {
		ancestors.delete(value);
	}
};

// STRUCTURAL: the entry point to that walker, so its input and output are the
// caller's log value before and after redaction.
export const redactLogValue = (
	value: unknown,
	config: RedactionConfig = {},
): unknown => {
	const extraKeys = new Set((config.keys ?? []).map(normalizeKey));
	const requestedDepth = config.maxDepth ?? 32;
	const maxDepth = Number.isFinite(requestedDepth)
		? Math.max(0, Math.floor(requestedDepth))
		: 32;
	return redactValue(value, config, extraKeys, new WeakSet(), 0, maxDepth);
};
