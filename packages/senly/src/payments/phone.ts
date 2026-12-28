import { E164_PHONE_PATTERN } from "@senly/shared";

import { currentCatalog } from "@/core/providers/catalog";

export function normalizePromptPhone(
	input: string,
	currency?: string,
	catalog = currentCatalog(),
) {
	const candidates = catalog.flatMap((provider) =>
		provider.networks.filter(
			(network) =>
				network.flow === "PUSH_PROMPT" &&
				(!currency || network.assets.some((asset) => asset.unit === currency)),
		),
	);
	const [only, other] = candidates;
	return normalizeChannelPhone(input, other ? undefined : only?.normalizePhone);
}

export function normalizeChannelPhone(
	input: string,
	normalize?: (phone: string) => string | null,
) {
	const normalized = normalize ? normalize(input) : input.replace(/\s+/g, "");
	return normalized && E164_PHONE_PATTERN.test(normalized) ? normalized : null;
}
