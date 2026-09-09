import { describe, expect, it } from "vitest";

import { isSealed, openSecret, sealSecret } from "@/core/security/secret-box";

const SECRET = "test-instance-secret-with-enough-entropy-1234567890";
const OTHER_SECRET = "a-different-instance-secret-abcdefghijklmnop";

describe("secret-box", () => {
	it("round-trips a plaintext secret", () => {
		const plaintext = "discord-access-token-xyz.abc-123";
		const sealed = sealSecret(plaintext, SECRET);
		expect(openSecret(sealed, SECRET)).toBe(plaintext);
	});

	it("round-trips empty and unicode plaintext", () => {
		for (const plaintext of ["", "🔐 clé secrète — 密钥", "a".repeat(4096)]) {
			expect(openSecret(sealSecret(plaintext, SECRET), SECRET)).toBe(plaintext);
		}
	});

	it("produces a versioned sb1 envelope, never the plaintext", () => {
		const plaintext = "super-secret";
		const sealed = sealSecret(plaintext, SECRET);
		expect(sealed.startsWith("sb1.")).toBe(true);
		expect(sealed).not.toContain(plaintext);
		expect(isSealed(sealed)).toBe(true);
	});

	it("uses a fresh IV each time (same input -> different ciphertext)", () => {
		const plaintext = "identical-input";
		const a = sealSecret(plaintext, SECRET);
		const b = sealSecret(plaintext, SECRET);
		expect(a).not.toBe(b);
		// ...but both decrypt back to the same plaintext.
		expect(openSecret(a, SECRET)).toBe(plaintext);
		expect(openSecret(b, SECRET)).toBe(plaintext);
	});

	it("fails to decrypt with the wrong secret (key separation holds)", () => {
		const sealed = sealSecret("token", SECRET);
		expect(() => openSecret(sealed, OTHER_SECRET)).toThrow();
	});

	it("detects tampering with the ciphertext (GCM auth)", () => {
		const sealed = sealSecret("token", SECRET);
		const parts = sealed.split(".");
		// Flip a byte in the ciphertext segment.
		const ct = Buffer.from(parts[3]!, "base64url");
		ct[0] = ct[0]! ^ 0x01;
		parts[3] = ct.toString("base64url");
		expect(() => openSecret(parts.join("."), SECRET)).toThrow();
	});

	it("detects tampering with the auth tag", () => {
		const sealed = sealSecret("token", SECRET);
		const parts = sealed.split(".");
		const tag = Buffer.from(parts[2]!, "base64url");
		tag[0] = tag[0]! ^ 0x01;
		parts[2] = tag.toString("base64url");
		expect(() => openSecret(parts.join("."), SECRET)).toThrow();
	});

	it("rejects a malformed or wrong-version envelope", () => {
		expect(() => openSecret("not-an-envelope", SECRET)).toThrow();
		expect(() => openSecret("sb9.a.b.c", SECRET)).toThrow();
		expect(() => openSecret("sb1.only.three", SECRET)).toThrow();
	});

	it("refuses to derive a key from an empty secret", () => {
		expect(() => sealSecret("x", "")).toThrow();
		expect(() => openSecret("sb1.a.b.c", "")).toThrow();
	});

	it("isSealed distinguishes envelopes from plaintext/nullish", () => {
		expect(isSealed("sb1.a.b.c")).toBe(true);
		expect(isSealed("plaintext-token")).toBe(false);
		expect(isSealed(null)).toBe(false);
		expect(isSealed(undefined)).toBe(false);
	});
});
