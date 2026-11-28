import { defineTableVersionManifest } from "../../versioning.js";

export default defineTableVersionManifest({
	version: "2026-11-26",
	changed: ["events", "payment_attempts", "payment_receipts", "refunds"],
	added: [
		"event_object_sequences",
		"operator_approvals",
		"provider_network_health",
		"refund_parties",
		"vat_bad_debt_reliefs",
		"x402_payments",
	],
});
