import { defineHandler, getRequestIP } from "nuxt/server";

import { useSenly } from "./billing.js";

export default defineHandler((event) =>
	useSenly().handler(event.req, { remoteAddress: getRequestIP(event) }),
);
