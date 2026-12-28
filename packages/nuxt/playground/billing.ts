import { daraja } from "@senly/provider/daraja";
import { evm } from "@senly/provider/evm";

import { defineSenlyConfig } from "../dist/runtime/config.js";

export default defineSenlyConfig({
	appName: "Acme",
	version: "2026-12-27",
	database: "postgres",
	mode: "test",
	providers: { daraja: daraja(), evm: evm() },
	trustSocketAddress: true,
});
