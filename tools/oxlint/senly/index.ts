import { eslintCompatPlugin } from "@oxlint/plugins";

import {
	createCurrencyBoundaryRule,
	loadCurrencyLiteralBaseline,
} from "./rules/currency-boundary.ts";
import { noCoreInClientEntryRule } from "./rules/no-core-in-client-entry.ts";
import { noDirectTerminalDetectionRule } from "./rules/no-direct-terminal-detection.ts";
import { noDirectTimeReadRule } from "./rules/no-direct-time-read.ts";
import { noTestCodeInSourceRule } from "./rules/no-test-code-in-source.ts";
import { optionalPeerImportRule } from "./rules/optional-peer-import.ts";
import { providerImportBoundaryRule } from "./rules/provider-import-boundary.ts";
import {
	createProviderNamesRule,
	loadProviderNamesBaseline,
} from "./rules/provider-names.ts";

const senlyPlugin = eslintCompatPlugin({
	meta: { name: "senly" },
	rules: {
		"currency-boundary": createCurrencyBoundaryRule(
			loadCurrencyLiteralBaseline(),
		),
		"no-core-in-client-entry": noCoreInClientEntryRule,
		"no-direct-terminal-detection": noDirectTerminalDetectionRule,
		"no-direct-time-read": noDirectTimeReadRule,
		"no-test-code-in-source": noTestCodeInSourceRule,
		"optional-peer-import": optionalPeerImportRule,
		"provider-import-boundary": providerImportBoundaryRule,
		"provider-names": createProviderNamesRule(loadProviderNamesBaseline()),
	},
});

export default senlyPlugin;
