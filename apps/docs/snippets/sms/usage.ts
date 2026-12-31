import { billing } from "./billing";

export function watchUsage(customerId: string, meterId: string) {
	return billing.usageAlerts.create({
		customer_id: customerId,
		meter_id: meterId,
		limit: 10000,
		thresholds: [{ type: "PERCENT", value: 80 }],
		channels: ["sms"],
	});
}
