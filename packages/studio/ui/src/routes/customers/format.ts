import type { CustomerSummary } from "../../../../src/lanes/domain/contract";

/**
 * What to call this customer on screen.
 *
 * A seeded instance is full of customers who never gave a name, and an email
 * address is how their owner thinks of them — so the address's local part
 * stands in for the name rather than leaving the identity column half empty.
 * The id is the last resort: a customer with nothing else is still someone
 * who has to be recognisable in a list.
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
