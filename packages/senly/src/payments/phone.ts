import { E164_PHONE_PATTERN } from "@senly/shared";

import { currentCatalog, promptChannels } from "@/core/providers/catalog";

export function normalizePromptPhone(
	input: string,
	currency?: string,
	catalog = currentCatalog(),
	testClockId?: string | null,
) {
	const [only, other] = promptChannels(currency, catalog, testClockId);
	return normalizeChannelPhone(
		input,
		other ? undefined : only?.network.normalizePhone,
	);
}

export function normalizeChannelPhone(
	input: string,
	normalize?: (phone: string) => string | null,
) {
	const normalized = normalize ? normalize(input) : input.replace(/\s+/g, "");
	return normalized && E164_PHONE_PATTERN.test(normalized) ? normalized : null;
}
