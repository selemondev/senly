import { Buffer } from "node:buffer";
import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

const KEY_BYTES = 32;
const INSTANCE_KEY_SALT = "senly:instance-key:v1";

const PURPOSES = {
	"field-encryption": {
		salt: "senly:secret-box:v1",
		info: "senly:field-encryption:aes-256-gcm",
	},
	"benefit-portal-token": {
		salt: INSTANCE_KEY_SALT,
		info: "senly:benefit-portal-token",
	},
	"customer-portal-token": {
		salt: INSTANCE_KEY_SALT,
		info: "senly:customer-portal-token",
	},
	"benefit-oauth-state": {
		salt: INSTANCE_KEY_SALT,
		info: "senly:benefit-oauth-state",
	},
	"stk-prompt-limit": {
		salt: INSTANCE_KEY_SALT,
		info: "senly:stk-prompt-limit",
	},
	"tunnel-events": {
		salt: INSTANCE_KEY_SALT,
		info: "senly:tunnel-events",
	},
	"playground-token": {
		salt: INSTANCE_KEY_SALT,
		info: "senly:playground-token",
	},
	"c2b-binding": {
		salt: INSTANCE_KEY_SALT,
		info: "senly:c2b-binding",
	},
	"license-key-lookup": {
		salt: INSTANCE_KEY_SALT,
		info: "senly:license-key-lookup",
	},
	"callback-intake": {
		salt: INSTANCE_KEY_SALT,
		info: "senly:callback-intake:aes-256-gcm",
	},
	"payer-identifier": {
		salt: INSTANCE_KEY_SALT,
		info: "senly:payer-identifier",
	},
	"cli-webhook-signing": {
		salt: INSTANCE_KEY_SALT,
		info: "senly:cli-webhook-signing",
	},
} as const satisfies Record<string, { salt: string; info: string }>;

export type InstanceKeyPurpose = keyof typeof PURPOSES;

export const deriveInstanceKey = (
	instanceSecret: string,
	purpose: InstanceKeyPurpose,
): Uint8Array => {
	if (!instanceSecret) {
		throw new Error(
			`instance-key: a non-empty instance secret is required to derive the ${purpose} key`,
		);
	}
	const { salt, info } = PURPOSES[purpose];
	return new Uint8Array(
		hkdfSync(
			"sha256",
			Buffer.from(instanceSecret, "utf8"),
			Buffer.from(salt, "utf8"),
			Buffer.from(info, "utf8"),
			KEY_BYTES,
		),
	);
};

export const tunnelEventsToken = (instanceSecret: string): string =>
	Buffer.from(deriveInstanceKey(instanceSecret, "tunnel-events")).toString(
		"base64url",
	);

export const payerHash = (
	instanceSecret: string,
	payer: { type: string; value: string },
): string =>
	createHmac("sha256", deriveInstanceKey(instanceSecret, "payer-identifier"))
		.update(`${payer.type}:${payer.value}`)
		.digest("hex");

export const cliWebhookSecret = (instanceSecret: string): string =>
	`whsec_${Buffer.from(deriveInstanceKey(instanceSecret, "cli-webhook-signing")).toString("base64")}`;

const BEARER_SCHEME = "bearer ";

export const hasTunnelEventsToken = (
	authorization: string | null | undefined,
	secret: string | undefined,
): boolean => {
	if (
		!secret ||
		authorization?.slice(0, BEARER_SCHEME.length).toLowerCase() !==
			BEARER_SCHEME
	) {
		return false;
	}
	return timingSafeEqual(
		createHash("sha256")
			.update(authorization.slice(BEARER_SCHEME.length))
			.digest(),
		createHash("sha256").update(tunnelEventsToken(secret)).digest(),
	);
};

export const PLAYGROUND_TOKEN_TTL_MS = 10 * 60 * 1000;

const PLAYGROUND_TOKEN_PREFIX = "sp1";

const playgroundSignature = (
	instanceSecret: string,
	expiresAtSeconds: string,
): string =>
	createHmac("sha256", deriveInstanceKey(instanceSecret, "playground-token"))
		.update(`${PLAYGROUND_TOKEN_PREFIX}.${expiresAtSeconds}`)
		.digest("base64url");

export interface PlaygroundToken {
	token: string;
	expiresAt: Date;
}

export const playgroundToken = (
	instanceSecret: string,
	now: Date,
): PlaygroundToken => {
	const expiresAtSeconds = Math.floor(
		(now.getTime() + PLAYGROUND_TOKEN_TTL_MS) / 1000,
	);
	const expires = String(expiresAtSeconds);
	return {
		token: `${PLAYGROUND_TOKEN_PREFIX}.${expires}.${playgroundSignature(instanceSecret, expires)}`,
		expiresAt: new Date(expiresAtSeconds * 1000),
	};
};

const hasPlaygroundToken = (
	authorization: string | null | undefined,
	secret: string,
	now: Date,
): boolean => {
	if (
		authorization?.slice(0, BEARER_SCHEME.length).toLowerCase() !==
		BEARER_SCHEME
	)
		return false;
	const parts = authorization.slice(BEARER_SCHEME.length).split(".");
	const [prefix, expires, signature] = parts;
	if (
		parts.length !== 3 ||
		prefix !== PLAYGROUND_TOKEN_PREFIX ||
		expires === undefined ||
		signature === undefined ||
		!/^\d{1,15}$/.test(expires)
	) {
		return false;
	}
	const valid = timingSafeEqual(
		createHash("sha256").update(signature).digest(),
		createHash("sha256").update(playgroundSignature(secret, expires)).digest(),
	);
	return valid && now.getTime() < Number(expires) * 1000;
};

export const devApiAccess = (
	authorization: string | null | undefined,
	secret: string | undefined,
	now: Date,
): "all" | "documented" | null => {
	if (!secret) return null;
	if (hasTunnelEventsToken(authorization, secret)) return "all";
	return hasPlaygroundToken(authorization, secret, now) ? "documented" : null;
};
