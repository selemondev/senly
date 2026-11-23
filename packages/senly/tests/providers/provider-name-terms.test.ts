import { describe, expect, test } from "vitest";

import { describeProviders } from "@/core/providers/catalog";

import { providerTermsIn } from "../../../../tools/oxlint/senly/rules/provider-names";

const UNLISTED_SLUGS = new Set(["base"]);

describe("provider name term lists", () => {
	test("cover every catalogue key, adapter id, network id, slug and display name", () => {
		const names = describeProviders().flatMap((provider) => [
			{ field: "key", value: provider.key },
			{ field: "adapterId", value: provider.adapterId },
			{ field: "name", value: provider.name },
			...provider.networks.flatMap((network) => [
				{ field: "network.id", value: network.id },
				{ field: "network.slug", value: network.slug },
				{ field: "network.name", value: network.name },
			]),
		]);

		expect(names.length).toBeGreaterThan(0);
		expect(
			names.filter(
				({ field, value }) =>
					providerTermsIn(value).length === 0 &&
					!(field === "network.slug" && UNLISTED_SLUGS.has(value)),
			),
		).toEqual([]);
	});
});
