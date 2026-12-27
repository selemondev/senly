import { defineSenlyConfig } from "../dist/runtime/config.js";

export default defineSenlyConfig({
	appName: "Acme",
	version: "2026-11-26",
	database: "postgres",
	trustSocketAddress: true,
});
