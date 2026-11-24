import { foldSettleChecks } from "@/core/payments/settle-check";

export const confirmedBy = (source: string) =>
	foldSettleChecks([{ source, outcome: "confirmed" }]);
