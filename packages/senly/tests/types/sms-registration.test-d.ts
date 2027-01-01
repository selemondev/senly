import type { createSms } from "@senly/sms";
import { africasTalking } from "@senly/sms/africas-talking";
import { mobileSasa } from "@senly/sms/mobilesasa";
import { termii } from "@senly/sms/termii";
import { twilio } from "@senly/sms/twilio";

import { createSenly, type SenlyOptions, type SmsSender } from "@/core/index";

declare const options: Omit<SenlyOptions, "sms">;
declare const client: ReturnType<typeof createSms>;
declare const existing: SmsSender;

const east = twilio({ from: "+14155550100", countries: ["US"], key: "east" });
const west = twilio({ from: "+14165550100", key: "west" });
const providers = [east, west] as const;

createSenly({ ...options, sms: east });
createSenly({ ...options, sms: providers });
createSenly({ ...options, sms: client });
createSenly({ ...options, sms: existing });
createSenly({
	...options,
	sms: [
		africasTalking({ from: "ACME", countries: ["KE", "UG", "TZ"] }),
		mobileSasa({ from: "ACME", countries: ["KE"] }),
		termii({ from: "ACME", countries: ["NG"] }),
		east,
		west,
	],
	smsWriters: {
		usageAlertThresholdReached({ meter, usage, limit }) {
			return limit === null
				? null
				: `${meter.name}: ${usage} of ${limit} units used.`;
		},
	},
});
createSenly({
	...options,
	sms: {
		async send({ to, text, idempotencyKey }) {
			const parts: string[] = [to, text, idempotencyKey];
			void parts;
			return { type: "accepted" };
		},
	},
});

// @ts-expect-error A registered SMS route needs at least one provider.
createSenly({ ...options, sms: [] });
// @ts-expect-error A configured client owns its own routes.
createSenly({ ...options, sms: [east, client] });
// @ts-expect-error Provider credentials come from the environment.
twilio({ from: "+14155550100", authToken: "inline" });
// @ts-expect-error Provider credentials come from the environment.
africasTalking({ from: "ACME", apiKey: "inline" });
// @ts-expect-error Provider credentials come from the environment.
termii({ from: "ACME", apiKey: "inline" });
// @ts-expect-error Provider credentials come from the environment.
mobileSasa({ from: "ACME", token: "inline" });
