import * as z from "zod";

import type { Metadata } from "@/core/utils/metadata";

const ENTITLED_BENEFITS_KEY = "_senly_entitled_benefit_ids";

const entitledBenefitsSchema = z.looseObject({
	[ENTITLED_BENEFITS_KEY]: z.array(z.string()).catch([]),
});

export const withCheckoutEntitledBenefits = (
	metadata: Metadata,
	benefitIds: readonly string[],
): Metadata => ({
	...metadata,
	[ENTITLED_BENEFITS_KEY]: [...new Set(benefitIds)],
});

export const readCheckoutEntitledBenefits = (
	metadata: Metadata | null | undefined,
): string[] => {
	const parsed = entitledBenefitsSchema.safeParse(metadata ?? {});
	return parsed.success ? parsed.data[ENTITLED_BENEFITS_KEY] : [];
};
