import { SenlyError } from "@senly/errors";

import type { SenlyOptions } from "../types/init";

const DEFAULT_FINALIZATION_GRACE_MINUTES = 60;
const MAX_FINALIZATION_GRACE_MINUTES = 4320;

export const resolveFinalizationGraceMs = (
	metering: SenlyOptions["metering"],
): number => {
	const minutes =
		metering?.finalizationGraceMinutes ?? DEFAULT_FINALIZATION_GRACE_MINUTES;
	if (
		!Number.isInteger(minutes) ||
		minutes < 0 ||
		minutes > MAX_FINALIZATION_GRACE_MINUTES
	) {
		throw new SenlyError(
			`metering.finalizationGraceMinutes is ${minutes}. Set it to whole minutes from 0 to ${MAX_FINALIZATION_GRACE_MINUTES}, or remove it to use ${DEFAULT_FINALIZATION_GRACE_MINUTES}.`,
		);
	}
	return minutes * 60_000;
};
