import { SenlyError } from "@senly/errors";
import type * as BullMqModule from "bullmq";

import { importOptionalPackage, importPeer } from "../utils/optional-package";

type BullMq = typeof BullMqModule;
type BullMqImporter = () => Promise<BullMq>;

const PURPOSE = "Senly background queues";
const DEFAULT_IMPORTER: BullMqImporter = () => importPeer<BullMq>("bullmq");

let loaded: BullMq | undefined;
let bullmqImporter: BullMqImporter = DEFAULT_IMPORTER;

export const loadBullmq = async (): Promise<BullMq> => {
	loaded ??= await importOptionalPackage("bullmq", PURPOSE, bullmqImporter);
	return loaded;
};

export const withBullmqImporter = async <T>(
	importer: BullMqImporter,
	run: () => Promise<T>,
): Promise<T> => {
	const previousLoaded = loaded;
	const previousImporter = bullmqImporter;
	loaded = undefined;
	bullmqImporter = importer;
	try {
		return await run();
	} finally {
		loaded = previousLoaded;
		bullmqImporter = previousImporter;
	}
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

// STRUCTURAL: checks whether an arbitrary caught value is BullMQ's dynamically loaded UnrecoverableError.
export const isUnrecoverableError = (error: unknown): boolean =>
	error instanceof bullmq().UnrecoverableError;
