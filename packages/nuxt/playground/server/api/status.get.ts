import { defineHandler } from "nuxt/server";

export default defineHandler(() => {
	const billing = useSenly();
	return { appName: billing.options.appName, version: billing.options.version };
});
