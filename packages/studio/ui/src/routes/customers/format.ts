import type { CustomerSummary } from "../../../../src/lanes/domain/contract";

/**
 * What to call this customer on screen. Seeded customers often have no name,
 * so the email's local part stands in, and the id is the last resort.
 */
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
