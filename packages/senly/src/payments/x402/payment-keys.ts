import { createHash } from "node:crypto";

import { payerHash } from "@/core/security/instance-key";

export const resourceUrlHash = (resourceUrl: string): string =>
	createHash("sha256").update(resourceUrl, "utf8").digest("hex");

export const removedX402Payer = (
	instanceSecret: string,
	payer: string,
): string =>
	payerHash(instanceSecret, { type: "address", value: payer.toLowerCase() });

export const isRemovedX402Payer = (payer: string): boolean =>
	/^[0-9a-f]{64}$/.test(payer);
