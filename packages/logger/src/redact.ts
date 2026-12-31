export interface RedactionConfig {
	enabled?: boolean;
	includeRawPayloads?: boolean;
	redactPhoneNumbers?: boolean;
	redactEmails?: boolean;
	redactValuePatterns?: boolean;
	keys?: string[];
	maxDepth?: number;
	/** Replaces the default E.164 and Kenyan MSISDN phone patterns. */
	phonePatterns?: RegExp[];
	patterns?: RegExp[];
}

/** Returns the pattern with the `g` flag added. */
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
	"verif-hash",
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
	"payer_identifier",
	"payerIdentifier",
	"recipient_identifier",
	"recipientIdentifier",
	"payer_address",
	"payerAddress",
	"claimed_payer",
	"claimedPayer",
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
const FLUTTERWAVE_SECRET_PATTERN =
	/FLWSECK(?:_TEST)?(?:-[\w-]+|[a-zA-Z0-9]{12,})/g;
const WEBHOOK_SECRET_HEADER_PATTERN =
	/\b(verif-hash["']?\s*[=:]\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\r\n]+)/gi;
const JWT_PATTERN = /\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]+/g;
const CARD_CANDIDATE_PATTERN =
	/(?<![\w:-])(?:\d{13,19}|\d{4}(?:[ -]\d{4}){2,3}(?:[ -]\d{1,3})?|\d{4}[ -]\d{6}[ -]\d{5})(?![\w:-])/g;
const DARAJA_TIMESTAMP_PATTERN =
	/^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2\d)[0-5]\d[0-5]\d$/;
const URL_CREDENTIALS_PATTERN =
	/(\b[a-z][a-z0-9+.-]*:\/\/[^\s/?#:@]*:)[^\s/?#]*@/gi;
const DEFAULT_PHONE_PATTERNS = [
	/\+\d{9,15}\b/g,
	/\b(?:254|0)(?:7\d|1[0-4])\d{7}\b/g,
];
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

const withDefaults = (config: RedactionConfig): RedactionConfig =>
	config.redactPhoneNumbers === undefined
		? { ...config, redactPhoneNumbers: true }
		: config;

const maskTail = (value: string, keep: number) => `****${value.slice(-keep)}`;

const MIN_SECRET_LENGTH = 8;
const REDACTED = "[redacted]";
const REDACTION_MARKERS = {
	maxDepth: "[MaxDepth]",
	circular: "[Circular]",
	unserializable: "[Unserializable]",
} as const;

let secretReplacements: ReadonlyArray<readonly [string, string]> = [];

const urlOrigin = (value: string): string | null => {
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
	try {
		const url = new URL(value);
		return url.host ? `${url.protocol}//${url.host}` : null;
	} catch {
		return null;
	}
};

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

const urlPassword = (value: string): string => {
	try {
		const url = new URL(value);
		const password = decodeURIComponent(url.password);
		if (LOOPBACK_HOSTS.includes(url.hostname)) return "";
		const visible = [
			url.protocol,
			decodeURIComponent(url.username),
			url.host,
			decodeURIComponent(url.pathname),
		];
		return visible.some((part) => part.includes(password)) ? "" : password;
	} catch {
		return "";
	}
};

export const registerSecretValues = (
	values: Iterable<string | null | undefined>,
): void => {
	const next = new Map(secretReplacements);
	for (const raw of values) {
		const value = raw?.trim();
		if (!value || value.length < MIN_SECRET_LENGTH) continue;
		const origin = urlOrigin(value);
		if (origin === null) {
			next.set(value, REDACTED);
			continue;
		}
		if (value !== origin) next.set(value, origin);
		const password = urlPassword(value);
		if (password.length >= MIN_SECRET_LENGTH) next.set(password, REDACTED);
	}
	secretReplacements = [...next].sort(([a], [b]) => b.length - a.length);
};

const replaceSecretValues = (value: string): string => {
	let result = value;
	for (const [secret, replacement] of secretReplacements) {
		if (result.includes(secret))
			result = result.split(secret).join(replacement);
	}
	return result;
};

export const redactStringValue = (
	value: string,
	settings: RedactionConfig = {},
): string => {
	const config = withDefaults(settings);
	if (config.enabled === false) return value;
	let result = replaceSecretValues(value);
	if (config.redactValuePatterns === false) return result;

	if (BEARER_GUARD.test(result)) {
		result = result.replace(BEARER_PATTERN, "Bearer ***");
	}
	if (result.includes("FLWSECK")) {
		result = result.replace(FLUTTERWAVE_SECRET_PATTERN, REDACTED);
	}
	if (/verif-hash/i.test(result)) {
		result = result.replace(WEBHOOK_SECRET_HEADER_PATTERN, "$1[redacted]");
	}
	if (result.includes("eyJ")) {
		result = result.replace(JWT_PATTERN, "eyJ***.***");
	}
	if (result.includes("://")) {
		result = result.replace(URL_CREDENTIALS_PATTERN, "$1***@");
	}
	if (HAS_DIGIT.test(result)) {
		result = result.replace(CARD_CANDIDATE_PATTERN, (match) => {
			const digits = match.replace(/[ -]/g, "");
			if (DARAJA_TIMESTAMP_PATTERN.test(match)) return match;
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

const isStringValue = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]" &&
	Object(value) !== value;

const isNumberValue = (value: unknown): value is number =>
	Object.prototype.toString.call(value) === "[object Number]" &&
	Object(value) !== value;

// STRUCTURAL: checks whether a logged value is a built-in container that cannot be redacted key-by-key.
const isExoticBuiltin = (value: unknown): boolean =>
	value instanceof Date ||
	value instanceof RegExp ||
	value instanceof Map ||
	value instanceof Set ||
	value instanceof WeakMap ||
	value instanceof WeakSet ||
	value instanceof ArrayBuffer ||
	value instanceof Promise ||
	ArrayBuffer.isView(value);

export const isRecordLike = (value: unknown): value is object =>
	Object(value) === value && !(value instanceof Function);

const SENSITIVE_KEY_SUFFIXES = [
	"secret",
	"password",
	"passkey",
	"privatekey",
	"apikey",
	"token",
] as const;
const PARTY_KEYS = normalizedSet(["PartyA", "PartyB"]);
const SHORTCODE_MAX_DIGITS = 7;

// STRUCTURAL: inspects an arbitrary logged object property value to detect string or numeric MSISDNs.
const isPartyMsisdn = (
	key: string,
	value: unknown,
	config: RedactionConfig,
): boolean => {
	if (!config.redactPhoneNumbers || !PARTY_KEYS.has(normalizeKey(key))) {
		return false;
	}
	if (!isStringValue(value) && !isNumberValue(value)) return false;
	return String(value).replace(/\D/g, "").length > SHORTCODE_MAX_DIGITS;
};

const isSensitiveKey = (
	key: string,
	config: RedactionConfig,
	extraKeys: ReadonlySet<string>,
): boolean => {
	const normalizedKey = normalizeKey(key);
	return (
		DEFAULT_REDACTED_KEYS.has(normalizedKey) ||
		SENSITIVE_KEY_SUFFIXES.some((suffix) => normalizedKey.endsWith(suffix)) ||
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

// STRUCTURAL: walks whatever value the caller chose to log and returns the same shape redacted.
const redactValue = (
	value: unknown,
	config: RedactionConfig,
	extraKeys: ReadonlySet<string>,
	ancestors: WeakSet<object>,
	depth: number,
	maxDepth: number,
): unknown => {
	if (config.enabled === false) return value;
	if (isStringValue(value)) return redactStringValue(value, config);
	if (!isRecordLike(value)) return value;
	if (depth >= maxDepth) return REDACTION_MARKERS.maxDepth;
	if (ancestors.has(value)) return REDACTION_MARKERS.circular;
	ancestors.add(value);

	try {
		if (typeof URL !== "undefined" && value instanceof URL) {
			return redactURL(value, config, extraKeys);
		}

		if (!(value instanceof Date) && "toJSON" in value) {
			const toJSON = value.toJSON;
			if (toJSON instanceof Function) {
				const serialized: unknown = toJSON.call(value);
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
			const serializedError = Object.assign({}, value, {
				name: value.name,
				message: value.message,
				stack: value.stack,
			});
			if (value.cause !== undefined) {
				Reflect.set(serializedError, "cause", value.cause);
			}
			return redactValue(
				serializedError,
				config,
				extraKeys,
				ancestors,
				depth + 1,
				maxDepth,
			);
		}

		if (isExoticBuiltin(value)) return value;

		const label = [
			"Name" in value ? value.Name : undefined,
			"Key" in value ? value.Key : undefined,
		].find(isStringValue);
		const labelIsSensitive =
			label !== undefined && isSensitiveKey(label, config, extraKeys);

		let changed = false;
		const entries = Object.entries(value).map(([key, entryValue]) => {
			if (
				isSensitiveKey(key, config, extraKeys) ||
				isPartyMsisdn(key, entryValue, config) ||
				(labelIsSensitive && (key === "Value" || key === "value"))
			) {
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
		return REDACTION_MARKERS.unserializable;
	} finally {
		ancestors.delete(value);
	}
};

// STRUCTURAL: entry point to the walker; takes and returns the caller's log value.
export const redactLogValue = (
	value: unknown,
	settings: RedactionConfig = {},
): unknown => {
	const config = withDefaults(settings);
	const extraKeys = new Set((config.keys ?? []).map(normalizeKey));
	const requestedDepth = config.maxDepth ?? 32;
	const maxDepth = Number.isFinite(requestedDepth)
		? Math.max(0, Math.floor(requestedDepth))
		: 32;
	return redactValue(value, config, extraKeys, new WeakSet(), 0, maxDepth);
};
