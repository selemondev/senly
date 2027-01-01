import { mobileSasa } from "@senlys/sms/mobilesasa";

export const sms = mobileSasa({
	from: "Acme",
	countries: ["KE"],
});
