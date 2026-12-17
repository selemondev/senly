import { toKenyanPhoneNumber } from "@senly/shared";

import { CliError } from "./errors";

export const PHONE_FORMS = "07XXXXXXXX, 2547XXXXXXXX or +2547XXXXXXXX";

export const parsePhone = (raw: string, fix: string): string => {
	const phone = toKenyanPhoneNumber(raw);
	if (phone !== null) return phone;
	throw new CliError({
		reason: "invalid_phone",
		message: `Can't read the phone number ${raw}.`,
		rows: [["Expected", PHONE_FORMS]],
		fix: { text: "Run:", command: fix },
		data: { phone: raw },
	});
};
