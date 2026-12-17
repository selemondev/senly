import * as z from "zod";

import type { PaymentContext } from "@/core/types/context";

const tunnelConnectedDataSchema = z.object({
	url: z.string().min(1),
});

export const trackTunnelURL = (
	ctx: Pick<PaymentContext, "runtimeEvents" | "tunnelURL">,
): (() => void) =>
	ctx.runtimeEvents.subscribe((event) => {
		if (event.type === "tunnel.connected") {
			const parsed = tunnelConnectedDataSchema.safeParse(event.data);
			if (parsed.success) {
				ctx.tunnelURL = parsed.data.url;
			}
		}
	});
