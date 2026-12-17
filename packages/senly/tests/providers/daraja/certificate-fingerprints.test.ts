import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
	PRODUCTION_CERTIFICATE,
	SANDBOX_CERTIFICATE,
} from "@/core/providers/daraja/certificates";

import { checkDarajaCertificates } from "../../../scripts/check-mpesa-certificates";

const SANDBOX_FINGERPRINT =
	"A5:42:C3:C6:7B:59:8A:33:7A:1C:C7:41:E5:43:4C:70:DE:56:50:81:E5:C8:53:E0:5A:51:C8:43:76:47:66:F0";
const PRODUCTION_FINGERPRINT =
	"94:17:91:52:12:AC:70:8D:3A:C8:2B:71:0E:71:D9:76:FA:0E:B7:83:F4:67:B1:59:C1:5A:D7:21:6E:F2:C1:6B";

const bundledFile = (name: string) =>
	readFileSync(
		resolve(
			import.meta.dirname,
			"../../../src/providers/daraja/certificates",
			name,
		),
	);

describe("the bundled M-PESA certificates", () => {
	it("keeps the recorded SHA-256 fingerprint of the sandbox certificate", () => {
		expect(new X509Certificate(SANDBOX_CERTIFICATE).fingerprint256).toBe(
			SANDBOX_FINGERPRINT,
		);
	});

	it("keeps the recorded SHA-256 fingerprint of the production certificate", () => {
		expect(new X509Certificate(PRODUCTION_CERTIFICATE).fingerprint256).toBe(
			PRODUCTION_FINGERPRINT,
		);
	});

	it("matches the .cer files that sit beside the source", () => {
		expect(
			new X509Certificate(bundledFile("SandboxCertificate.cer")).fingerprint256,
		).toBe(SANDBOX_FINGERPRINT);
		expect(
			new X509Certificate(bundledFile("ProductionCertificate.cer"))
				.fingerprint256,
		).toBe(PRODUCTION_FINGERPRINT);
	});
});

describe("the certificate drift check", () => {
	const serve =
		(files: Record<string, Buffer | number>) => async (url: string) => {
			const body = files[url.split("/").at(-1) ?? ""];
			return body === undefined || Buffer.isBuffer(body)
				? new Response(new Uint8Array(body ?? []))
				: new Response("", { status: body });
		};

	const published = {
		"SandboxCertificate.cer": bundledFile("SandboxCertificate.cer"),
		"ProductionCertificate.cer": bundledFile("ProductionCertificate.cer"),
	};

	it("reports both files unchanged when Safaricom serves the bundled bytes", async () => {
		const checks = await checkDarajaCertificates(serve(published));

		expect(checks.map(({ name, status }) => ({ name, status }))).toEqual([
			{ name: "SandboxCertificate.cer", status: "unchanged" },
			{ name: "ProductionCertificate.cer", status: "unchanged" },
		]);
	});

	it("reports a changed file with both fingerprints when the files swap", async () => {
		const checks = await checkDarajaCertificates(
			serve({
				"SandboxCertificate.cer": published["ProductionCertificate.cer"],
				"ProductionCertificate.cer": published["ProductionCertificate.cer"],
			}),
		);

		expect(checks[0]).toEqual({
			name: "SandboxCertificate.cer",
			status: "changed",
			bundled: SANDBOX_FINGERPRINT,
			published: PRODUCTION_FINGERPRINT,
		});
		expect(checks[1]?.status).toBe("unchanged");
	});

	it("reports a file that answers with an error status as unreadable", async () => {
		const checks = await checkDarajaCertificates(
			serve({ ...published, "ProductionCertificate.cer": 404 }),
		);

		expect(checks[1]).toMatchObject({
			status: "unreadable",
			detail: "HTTP 404",
		});
	});

	it("reports a body that is not a certificate as unreadable", async () => {
		const checks = await checkDarajaCertificates(
			serve({ ...published, "SandboxCertificate.cer": Buffer.from("<html>") }),
		);

		expect(checks[0]?.status).toBe("unreadable");
	});

	it("reports a network failure as unreadable", async () => {
		const checks = await checkDarajaCertificates(async () => {
			throw new Error("getaddrinfo ENOTFOUND");
		});

		expect(checks.map((check) => check.status)).toEqual([
			"unreadable",
			"unreadable",
		]);
	});
});
