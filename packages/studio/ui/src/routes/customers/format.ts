import type { CustomerSummary } from "../../../../src/lanes/domain/contract";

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
	if (typeof metadata === "object" && Object.keys(metadata).length === 0) {
		return null;
	}
	return JSON.stringify(metadata);
};
