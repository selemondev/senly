import { createCipheriv, createHash, createHmac, hkdfSync } from "node:crypto";

export const DEFAULT_SIGNING_SECRET =
	"whsec_c2VubHktc3R1ZGlvLWZpeHR1cmUtc2lnbmluZy1rZXk=";

export const resolveSigningSecret = (): string =>
	process.env.SENLY_WEBHOOK_SECRET ??
	process.env.SENLY_FIXTURE_SECRET ??
	DEFAULT_SIGNING_SECRET;

const FIELD_KEY_SALT = "senly:secret-box:v1";
const FIELD_KEY_INFO = "senly:field-encryption:aes-256-gcm";

// The IV derives from the plaintext so a re-seed writes byte-identical rows; real sealing draws a random IV.
export const sealWithInstanceSecret = (
	plaintext: string,
	instanceSecret: string,
): string => {
	const key = Buffer.from(
		hkdfSync(
			"sha256",
			Buffer.from(instanceSecret, "utf8"),
			Buffer.from(FIELD_KEY_SALT, "utf8"),
			Buffer.from(FIELD_KEY_INFO, "utf8"),
			32,
		),
	);
	const iv = createHash("sha256").update(plaintext).digest().subarray(0, 12);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	const ciphertext = Buffer.concat([
		cipher.update(plaintext, "utf8"),
		cipher.final(),
	]);
	return [
		"sb1",
		iv.toString("base64url"),
		cipher.getAuthTag().toString("base64url"),
		ciphertext.toString("base64url"),
	].join(".");
};

export const payerHashWithInstanceSecret = (
	payer: { type: "phone" | "address"; value: string },
	instanceSecret: string,
): string =>
	createHmac(
		"sha256",
		Buffer.from(
			hkdfSync(
				"sha256",
				Buffer.from(instanceSecret, "utf8"),
				Buffer.from("senly:instance-key:v1", "utf8"),
				Buffer.from("senly:payer-identifier", "utf8"),
				32,
			),
		),
	)
		.update(`${payer.type}:${payer.value}`)
		.digest("hex");

export const fixtureEndpointSecret = (label: string): string =>
	`whsec_${createHash("sha256").update(`endpoint:${label}`).digest().toString("base64")}`;
