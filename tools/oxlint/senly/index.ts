import { eslintCompatPlugin } from "@oxlint/plugins";

import { noDirectTerminalDetectionRule } from "./rules/no-direct-terminal-detection.ts";
import { noDirectTimeReadRule } from "./rules/no-direct-time-read.ts";
import {
	createProviderImportBoundaryRule,
	loadBaseline,
} from "./rules/provider-import-boundary.ts";

const senlyPlugin = eslintCompatPlugin({
	meta: { name: "senly" },
	rules: {
		"no-direct-terminal-detection": noDirectTerminalDetectionRule,
		"no-direct-time-read": noDirectTimeReadRule,
		"provider-import-boundary":
			createProviderImportBoundaryRule(loadBaseline()),
	},
});

export default senlyPlugin;
