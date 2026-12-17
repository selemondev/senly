import { X509Certificate } from "node:crypto";

import {
	PRODUCTION_CERTIFICATE,
	SANDBOX_CERTIFICATE,
} from "../src/providers/daraja/certificates";

const BASE_URL = "https://developer.safaricom.co.ke/certificates";

const BUNDLED = [
	{ name: "SandboxCertificate.cer", pem: SANDBOX_CERTIFICATE },
	{ name: "ProductionCertificate.cer", pem: PRODUCTION_CERTIFICATE },
] as const;

export type CertificateCheck = {
	name: string;
	status: "unchanged" | "changed" | "unreadable";
	bundled: string;
	published?: string;
	detail?: string;
};

export const checkDarajaCertificates = async (
	fetchFile: (url: string) => Promise<Response> = fetch,
): Promise<CertificateCheck[]> =>
	Promise.all(
		BUNDLED.map(async ({ name, pem }): Promise<CertificateCheck> => {
			const bundled = new X509Certificate(pem).fingerprint256;
			try {
				const response = await fetchFile(`${BASE_URL}/${name}`);
				if (!response.ok) {
					return {
						name,
						status: "unreadable",
						bundled,
						detail: `HTTP ${response.status}`,
					};
				}
				const published = new X509Certificate(
					Buffer.from(await response.arrayBuffer()),
				).fingerprint256;
				return {
					name,
					status: published === bundled ? "unchanged" : "changed",
					bundled,
					published,
				};
			} catch (cause) {
				return {
					name,
					status: "unreadable",
					bundled,
					detail: cause instanceof Error ? cause.message : String(cause),
				};
			}
		}),
	);

if (import.meta.main) {
	const checks = await checkDarajaCertificates();
	for (const check of checks) {
		const suffix =
			check.status === "changed"
				? ` published ${check.published}, bundled ${check.bundled}`
				: check.status === "unreadable"
					? ` ${check.detail}`
					: ` ${check.bundled}`;
		console.log(`${check.status.toUpperCase()} ${check.name}${suffix}`);
	}
	if (checks.some((check) => check.status !== "unchanged"))
		process.exitCode = 1;
}
