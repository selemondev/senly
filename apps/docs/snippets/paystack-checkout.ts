import { paystack } from "@senlys/provider/paystack";

export const providers = [
	paystack({
		channel: ["card", "mobile_money"],
		checkout: { experience: "provider" },
	}),
];
