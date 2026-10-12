import { eslintCompatPlugin } from "@oxlint/plugins";

import { noDirectTimeReadRule } from "./rules/no-direct-time-read.ts";

const senlyPlugin = eslintCompatPlugin({
	meta: { name: "senly" },
	rules: {
		"no-direct-time-read": noDirectTimeReadRule,
	},
});

export default senlyPlugin;
