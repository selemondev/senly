export const REDACTED_PLACEHOLDER = "[REDACTED]";

const MINIMUM_LITERAL_SECRET_LENGTH = 6;

const SENSITIVE_FIELD_NAME_PATTERN =
	/^(?:.*(?:secret|password|passwd|passkey|passphrase|private[_-]?key|api[_-]?key|access[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|bearer|client[_-]?secret|signing[_-]?key|webhook[_-]?secret|encryption[_-]?key|master[_-]?key|session[_-]?token|credential)|(?:.*[_-])?token|authorization|proxy-authorization|x-api-key|verif-hash|cookie|set-cookie)$/i;

interface TokenRedactionRule {
	readonly identifier: string;
	readonly pattern: RegExp;
	readonly replacement: string;
}

const TOKEN_REDACTION_RULES: readonly TokenRedactionRule[] = [
	{
		identifier: "pem_private_key",
		pattern:
			/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
		replacement: "[REDACTED:PRIVATE_KEY]",
	},
	{
		identifier: "connection_string_credentials",
		pattern:
			/\b((?:postgres(?:ql)?|mysql|mariadb|rediss?|mongodb(?:\+srv)?|amqps?):\/\/)([^/\s:@]+):([^/\s@]+)@/gi,
		replacement: "$1$2:[REDACTED:PASSWORD]@",
	},
	{
		identifier: "http_authorization_header",
		pattern: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
		replacement: "$1 [REDACTED:TOKEN]",
	},
	{
		identifier: "webhook_secret_header",
		pattern:
			/\b(verif-hash["']?\s*[=:]\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\r\n]+)/gi,
		replacement: "$1[REDACTED:SECRET]",
	},
	{
		identifier: "prefixed_api_or_webhook_secret",
		pattern:
			/\b(?:whsec|sk_live|sk_test|sk_sandbox|rk_live|rk_test|pk_live|senly_sk)_[A-Za-z0-9_-]{12,}|FLWSECK(?:_TEST)?(?:-[\w-]+|[a-zA-Z0-9]{12,})/g,
		replacement: "[REDACTED:SECRET]",
	},
	{
		// Resend keys mix letters and digits after `re_`; plain snake_case words do not.
		identifier: "resend_api_key",
		pattern:
			/\bre_(?=[A-Za-z0-9_]*\d)(?=[A-Za-z0-9_]*[A-Z])[A-Za-z0-9_]{20,}\b/g,
		replacement: "[REDACTED:SECRET]",
	},
	{
		identifier: "json_web_token",
		pattern:
			/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
		replacement: "[REDACTED:JWT]",
	},
];

type RedactedScalar =
	| string
	| number
	| boolean
	| bigint
	| symbol
	| null
	| undefined
	| ((...args: never[]) => void);

type RedactedValue =
	| RedactedScalar
	| readonly RedactedValue[]
	| { readonly [key: string]: RedactedValue };

const isString = (value: unknown): value is string =>
	Object(value) !== value &&
	Object.prototype.toString.call(value) === "[object String]";

const isNonNullObject = (value: unknown): value is object =>
	Object(value) === value && !(value instanceof Function);

export interface SecretRedactorOptions {
	readonly sensitiveValues?: readonly string[];
	readonly extraSensitiveFieldNames?: readonly string[];
}

export class SecretRedactor {
	private readonly literalVariants: Set<string> = new Set();
	private readonly extraSensitiveFieldSet: Set<string>;

	public constructor(options: SecretRedactorOptions = {}) {
		this.extraSensitiveFieldSet = new Set(
			(options.extraSensitiveFieldNames ?? []).map((fieldName) =>
				fieldName.toLowerCase(),
			),
		);
		for (const sensitiveValue of options.sensitiveValues ?? []) {
			this.registerSensitiveValue(sensitiveValue);
		}
	}

	public registerSensitiveValue(rawValue: string | undefined): void {
		if (rawValue === undefined) {
			return;
		}
		const trimmedValue = rawValue.trim();
		if (trimmedValue.length < MINIMUM_LITERAL_SECRET_LENGTH) {
			return;
		}
		this.literalVariants.add(trimmedValue);
		const urlEncodedValue = encodeURIComponent(trimmedValue);
		if (urlEncodedValue.length >= MINIMUM_LITERAL_SECRET_LENGTH) {
			this.literalVariants.add(urlEncodedValue);
		}
		const base64EncodedValue = Buffer.from(trimmedValue, "utf8").toString(
			"base64",
		);
		if (base64EncodedValue.length >= MINIMUM_LITERAL_SECRET_LENGTH) {
			this.literalVariants.add(base64EncodedValue);
		}
	}

	public isSensitiveFieldName(fieldName: string): boolean {
		const normalizedFieldName = fieldName.trim().toLowerCase();
		if (this.extraSensitiveFieldSet.has(normalizedFieldName)) {
			return true;
		}
		return SENSITIVE_FIELD_NAME_PATTERN.test(normalizedFieldName);
	}

	public redactText(inputText: string): string {
		let sanitizedText = inputText;
		for (const literalVariant of this.literalVariants) {
			if (sanitizedText.includes(literalVariant)) {
				sanitizedText = sanitizedText.replaceAll(
					literalVariant,
					REDACTED_PLACEHOLDER,
				);
			}
		}
		for (const rule of TOKEN_REDACTION_RULES) {
			sanitizedText = sanitizedText.replace(rule.pattern, rule.replacement);
		}
		return sanitizedText;
	}

	public redactValue<T>(inputValue: T): T {
		const visitedObjects = new WeakSet<object>();
		// SAFETY: redactRecursive preserves the runtime structure of inputValue while redacting sensitive strings and fields.
		return this.redactRecursive(inputValue, visitedObjects) as T;
	}

	// STRUCTURAL: recursive secret redactor walks arbitrary values without a fixed schema.
	private redactRecursive(
		currentValue: unknown,
		visitedObjects: WeakSet<object>,
	): RedactedValue {
		if (isString(currentValue)) {
			return this.redactText(currentValue);
		}
		if (!isNonNullObject(currentValue)) {
			// SAFETY: isString and isNonNullObject exclude strings and non-function objects, leaving only scalar or function values.
			return currentValue as RedactedScalar;
		}
		if (visitedObjects.has(currentValue)) {
			return "[Circular]";
		}
		visitedObjects.add(currentValue);

		if (Array.isArray(currentValue)) {
			return currentValue.map((element) =>
				this.redactRecursive(element, visitedObjects),
			);
		}

		if (currentValue instanceof Error) {
			return {
				name: currentValue.name,
				message: this.redactText(currentValue.message),
			};
		}

		const sanitizedRecord: { [key: string]: RedactedValue } = {};
		for (const [entryKey, entryValue] of Object.entries(currentValue)) {
			if (this.isSensitiveFieldName(entryKey)) {
				sanitizedRecord[entryKey] =
					entryValue === null || entryValue === undefined
						? entryValue
						: REDACTED_PLACEHOLDER;
			} else {
				sanitizedRecord[entryKey] = this.redactRecursive(
					entryValue,
					visitedObjects,
				);
			}
		}
		return sanitizedRecord;
	}
}
