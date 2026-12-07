import { defineTableVersionManifest } from "../../versioning.js";

export default defineTableVersionManifest({
	version: "2026-11-26",
	changed: [
		"audit_logs",
		"benefit_grants",
		"events",
		"payment_attempts",
		"payment_receipts",
		"refunds",
		"subscription_seats",
	],
	added: [
		"operator_approvals",
		"provider_network_health",
		"sequences",
		"vat_bad_debt_reliefs",
		"x402_payments",
	],
});
