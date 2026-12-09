import * as z from "zod";

import type { CustomerSummary } from "../../../../src/lanes/domain/contract";

const metadataContainerSchema = z.union([
	z.record(z.string(), z.unknown()),
	z.array(z.unknown()),
]);

export const customerName = (customer: CustomerSummary): string => {
	const name = [customer.firstName, customer.lastName]
		.filter((part): part is string => part !== null && part !== "")
		.join(" ");
	if (name !== "") return name;
	if (customer.email !== null && customer.email !== "") {
		const at = customer.email.indexOf("@");
		return at === -1 ? customer.email : customer.email.slice(0, at);
	}
	return customer.phoneNumber ?? customer.id;
};

export const defaultTimeZoneLabel = (zone: string): string =>
	`Default (${zone})`;

export const metadataText = (metadata: unknown): string | null => {
	if (metadata === null || metadata === undefined) return null;
	const container = metadataContainerSchema.safeParse(metadata);
	if (container.success && Object.keys(container.data).length === 0) {
		return null;
	}
	return JSON.stringify(metadata);
};
