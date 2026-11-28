import { describe, expect, test } from "vitest";

import { getRouterEndpoints } from "@/core/api";
import { isHiddenFromReference } from "@/core/api/reference-visibility";
import type { PaymentContext } from "@/core/types/context";

// SAFETY: getRouterEndpoints reads only options and pluginNamespaces.
const context = {
	options: { appName: "Acme", version: "2026-11-26" },
	pluginNamespaces: {},
} as unknown as PaymentContext;

type RoutedEndpoint = {
	path: string;
	options: {
		method: string | string[];
		operationId?: string;
		metadata?: { SERVER_ONLY?: boolean; hideFromReference?: boolean };
	};
};

const payoutEndpoints = Object.values(getRouterEndpoints(context))
	.filter(
		(value): value is RoutedEndpoint =>
			typeof value === "function" && "path" in value && "options" in value,
	)
	.filter(
		(endpoint) =>
			endpoint.path.startsWith("/payouts") ||
			endpoint.path.startsWith("/account_balance"),
	);

const byOperation = (operationId: string): RoutedEndpoint => {
	const endpoint = payoutEndpoints.find(
		(candidate) => candidate.options.operationId === operationId,
	);
	if (!endpoint) throw new Error(`No endpoint ${operationId}`);
	return endpoint;
};

describe("payout route exposure", () => {
	test("registers every payout and account balance route", () => {
		expect(
			payoutEndpoints
				.map(
					(endpoint) =>
						`${[endpoint.options.method].flat().join(",")} ${endpoint.path}`,
				)
				.sort(),
		).toEqual([
			"DELETE /payouts/:id/reporting",
			"GET /account_balance",
			"GET /payouts",
			"GET /payouts/:id",
			"POST /account_balance",
			"POST /payouts",
			"POST /payouts/:id/cancel",
			"POST /payouts/:id/process",
			"PUT /payouts/:id/reporting",
		]);
	});

	test("keeps every payout and account balance route server-only", () => {
		const reachable = payoutEndpoints.filter(
			(endpoint) => endpoint.options.metadata?.SERVER_ONLY !== true,
		);

		expect(reachable.map((endpoint) => endpoint.path)).toEqual([]);
	});

	test("hides create, process and the reporting routes from the API reference", () => {
		const hidden = payoutEndpoints
			.filter((endpoint) => isHiddenFromReference(endpoint.options.metadata))
			.map((endpoint) => endpoint.options.operationId)
			.sort();

		expect(hidden).toEqual([
			"createPayout",
			"deletePayoutReporting",
			"processPayout",
			"setPayoutReporting",
		]);
	});

	test("documents retrieve, list, cancel and the account balance routes", () => {
		for (const operationId of [
			"retrievePayout",
			"listPayouts",
			"cancelPayout",
			"requestAccountBalance",
			"retrieveLatestAccountBalance",
		]) {
			expect(
				isHiddenFromReference(byOperation(operationId).options.metadata),
			).toBe(false);
		}
	});
});
