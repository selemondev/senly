import { Buffer } from "node:buffer";
import { createHash, hkdfSync, timingSafeEqual } from "node:crypto";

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
	"c2b-binding": {
		salt: INSTANCE_KEY_SALT,
		info: "senly:c2b-binding",
	},
} as const satisfies Record<string, { salt: string; info: string }>;

type InstanceKeyPurpose = keyof typeof PURPOSES;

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
