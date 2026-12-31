import { termii } from "@senlys/sms/termii";

export const sms = termii({
	countries: ["NG"],
	from: "Acme",
	channel: "dnd",
	type: "plain",
});
