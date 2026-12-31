import { createSms } from "@senlys/sms";
import { sqliteStorage } from "@senlys/sms/sqlite";

import { sms as provider } from "./twilio";

export const storage = sqliteStorage("./sms.sqlite", "acme");

export const sms = createSms({
	baseURL: "https://billing.acme.example",
	providers: [provider],
	storage,
});
