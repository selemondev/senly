import { describe, expect, it } from "vitest";

import { providersStartupLine } from "@/core/providers/startup-line";
import type {
	NetworkReport,
	ProvidersReport,
	Reason,
} from "@/core/providers/types";

const network = (
	state: NetworkReport["state"],
	reasons: readonly Reason[] = [],
	warnings: readonly Reason[] = [],
): NetworkReport => ({
	id: "mpesa",
	slug: "mpesa",
	name: "M-PESA",
	mode: "test",
	assets: ["KES"],
	state,
	ports: state === "active" ? ["collect"] : [],
	reasons,
	warnings,
});

const report = (...networks: NetworkReport[]): ProvidersReport => ({
	mode: "test",
	storedMode: null,
	currencies: [],
	x402: { state: "unset", origin: null, reasons: [] },
	providers: networks.map((entry, index) => ({
		key: `provider_${index}`,
		name: `Provider ${index}`,
		adapterId: `PROVIDER_${index}`,
		status: entry.state === "active" ? "active" : "inactive",
		packages: [],
		networks: [entry],
	})),
});

const MISSING: Reason = { type: "missing_variable", variable: "SENLY_URL" };

describe("providers startup line level", () => {
	it.each([
		[
			"no provider active",
			report(network("incomplete", [MISSING])),
			false,
			"error",
		],
		[
			"production with an inactive provider",
			report(network("active"), network("incomplete", [MISSING])),
			true,
			"error",
		],
		[
			"an inactive provider outside production",
			report(network("active"), network("incomplete", [MISSING])),
			false,
			"warn",
		],
		[
			"every provider active with no warning",
			report(network("active")),
			true,
			"info",
		],
	] as const)(
		"logs %s at the expected level",
		(_, input, production, level) => {
			expect(
				providersStartupLine(input, { production, studio: false }).level,
			).toBe(level);
		},
	);

	it("caps a non-production Studio run at info", () => {
		const input = report(network("unset", [MISSING]));

		expect(
			providersStartupLine(input, { production: false, studio: true }).level,
		).toBe("info");
		expect(
			providersStartupLine(input, { production: true, studio: true }).level,
		).toBe("error");
	});

	it("names every alternative of a one-of variable and the fix of an invalid one", () => {
		const { message } = providersStartupLine(
			report(
				network("invalid", [
					{
						type: "invalid_variable",
						variable: "DARAJA_ENVIRONMENT",
						code: "DARAJA_ENVIRONMENT_UNKNOWN",
						fix: "Set DARAJA_ENVIRONMENT to sandbox or production, or remove it to follow NODE_ENV.",
					},
					{
						type: "missing_variable",
						variable: "DARAJA_SECURITY_CREDENTIAL",
						alternatives: ["DARAJA_INITIATOR_PASSWORD"],
					},
				]),
			),
			{ production: false, studio: false },
		);

		expect(message).toBe(
			"Payment providers: Provider 0 inactive: invalid_variable DARAJA_ENVIRONMENT (DARAJA_ENVIRONMENT_UNKNOWN): Set DARAJA_ENVIRONMENT to sandbox or production, or remove it to follow NODE_ENV. | missing_variable DARAJA_SECURITY_CREDENTIAL or DARAJA_INITIATOR_PASSWORD.",
		);
	});
});
