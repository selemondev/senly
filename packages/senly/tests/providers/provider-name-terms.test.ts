import { PROVIDER_CATALOG } from "@senly/provider/catalog";
import { describe, expect, test } from "vitest";

import { describeProviders } from "@/core/providers/catalog";
import type { ProviderDescription } from "@/core/providers/types";

import { providerTermsIn } from "../../../../tools/oxlint/senly/rules/provider-names";

const UNLISTED_COMMON_WORDS = new Set(["base"]);

const uncoveredProviderNames = (
	providers: readonly Pick<
		ProviderDescription,
		"key" | "adapterId" | "name" | "networks"
	>[],
) =>
	providers
		.flatMap((provider) => [
			{ field: "key", value: provider.key },
			{ field: "adapterId", value: provider.adapterId },
			{ field: "name", value: provider.name },
			...provider.networks.flatMap((network) => [
				{ field: "network.id", value: network.id },
				{ field: "network.slug", value: network.slug },
				{ field: "network.name", value: network.name },
			]),
		])
		.filter(
			({ field, value }) =>
				providerTermsIn(value).length === 0 &&
				!(
					field.startsWith("network.") &&
					UNLISTED_COMMON_WORDS.has(value.toLowerCase())
				),
		);

describe("provider name term lists", () => {
	test("cover every catalogue key, adapter id, network id, slug and display name", () => {
		const providers = describeProviders(PROVIDER_CATALOG);
		expect(providers.length).toBeGreaterThan(0);
		expect(uncoveredProviderNames(providers)).toEqual([]);
	});

	test("report an uncovered catalogue key or network slug", () => {
		const uncovered = uncoveredProviderNames([
			{
				key: "flutterwave",
				adapterId: "DARAJA",
				name: "M-PESA",
				networks: [
					{
						id: "mpesa",
						slug: "celo",
						name: "M-PESA",
						assets: [],
						variables: [],
					},
				],
			},
		]);

		expect(uncovered).toEqual([
			{ field: "key", value: "flutterwave" },
			{ field: "network.slug", value: "celo" },
		]);
	});
});
