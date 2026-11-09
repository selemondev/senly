import { describe, expect, it } from "vitest";

import type { CustomerSummary } from "../../src/lanes/domain/contract";
import {
	customerSelectLabel,
	lineProductQuery,
	usageCustomerOption,
} from "../src/components/catalog-pickers";

const ID = "cus_40010000-0014-4000-8000-0000000f4254";

const customer = (patch: Partial<CustomerSummary>): CustomerSummary => ({
	id: ID,
	email: null,
	phoneNumber: null,
	firstName: null,
	lastName: null,
	externalId: null,
	createdAt: "2025-12-25T00:00:00.000Z",
	...patch,
});

describe("customerSelectLabel", () => {
	it("shows a name the search or a pick already gave", () => {
		expect(
			customerSelectLabel(ID, "Amina Achieng", {
				customer: undefined,
				pending: true,
			}),
		).toBe("Amina Achieng");
	});

	it("names a value from the URL once its lookup answers, as the lists do", () => {
		expect(
			customerSelectLabel(ID, undefined, {
				customer: customer({ firstName: "Amina", lastName: "Achieng" }),
				pending: false,
			}),
		).toBe("Amina Achieng");
		expect(
			customerSelectLabel(ID, undefined, {
				customer: customer({ email: "amina.achieng20@acme.test" }),
				pending: false,
			}),
		).toBe("amina.achieng20");
	});

	it("stays blank while the lookup runs rather than flash the id", () => {
		expect(
			customerSelectLabel(ID, undefined, {
				customer: undefined,
				pending: true,
			}),
		).toBe("");
	});

	it("keeps the id when the lookup finds nobody", () => {
		expect(
			customerSelectLabel(ID, undefined, {
				customer: undefined,
				pending: false,
			}),
		).toBe(ID);
	});
});

describe("usageCustomerOption", () => {
	it("offers a customer with an external id and holds back one without", () => {
		const named = {
			firstName: "Amina",
			lastName: "Achieng",
			email: "amina@acme.test",
		};
		expect(
			usageCustomerOption(customer({ ...named, externalId: "usr_42" })),
		).toEqual({
			id: ID,
			label: "Amina Achieng",
			hint: "amina@acme.test",
			disabled: false,
		});
		expect(usageCustomerOption(customer(named))).toEqual({
			id: ID,
			label: "Amina Achieng",
			hint: "Needs an external ID",
			disabled: true,
		});
	});
});

describe("lineProductQuery", () => {
	it("offers only active products to checkout and invoice lines", () => {
		expect(lineProductQuery("")).toEqual({ limit: 10, active: true });
		expect(lineProductQuery("shuka")).toEqual({
			limit: 10,
			active: true,
			search: "shuka",
		});
	});
});
