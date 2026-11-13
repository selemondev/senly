import { SenlyError } from "@senly/errors";
import type * as BullMqModule from "bullmq";

import { importOptionalPackage } from "../utils/optional-package";

type BullMq = typeof BullMqModule;

const PURPOSE = "Senly background queues";

let loaded: BullMq | undefined;

export const loadBullmq = async (): Promise<BullMq> => {
	loaded ??= await importOptionalPackage(
		"bullmq",
		PURPOSE,
		() => import("bullmq"),
	);
	return loaded;
};

export const bullmq = (): BullMq => {
	if (!loaded) {
		throw new SenlyError(
			`${PURPOSE} need the package "bullmq", and Senly did not load it yet. Call loadBullmq before the first use.`,
		);
	}
	return loaded;
};

export const delayedError = (): Error => new (bullmq().DelayedError)();

export const unrecoverableError = (message?: string): Error =>
	new (bullmq().UnrecoverableError)(message);

export const isUnrecoverableError = (error: unknown): boolean =>
	error instanceof bullmq().UnrecoverableError;
