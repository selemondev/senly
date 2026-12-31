import { previewSmsRoute } from "@senlys/sms";
import { africasTalking } from "@senlys/sms/africas-talking";
import { termii } from "@senlys/sms/termii";

const providers = [
	africasTalking({ countries: ["KE"] }),
	termii({ countries: ["NG"], from: "Acme" }),
];

const route = previewSmsRoute(providers, { to: "+254712345678" });
console.log(route);
