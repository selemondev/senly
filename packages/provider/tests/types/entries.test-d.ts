import type { PaymentProvider } from "@senly/provider";
import { daraja } from "@senly/provider/daraja";
import { paystack } from "@senly/provider/paystack";

daraja() satisfies PaymentProvider<"daraja", "default">;
paystack({ channel: ["card"] }) satisfies PaymentProvider<
	"paystack",
	"default"
>;
paystack({
	channel: "mobile_money",
	checkout: { experience: "provider" },
}) satisfies PaymentProvider<"paystack", "provider">;
// @ts-expect-error Daraja cannot process card payments.
daraja({ channel: "card" });
// @ts-expect-error Paystack only exposes the channels it implements.
paystack({ channel: "mpesa" });
