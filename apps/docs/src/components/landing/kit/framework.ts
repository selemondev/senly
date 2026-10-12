// No "use client": server components read these constants; the hook lives in use-framework.ts.

import { createStoredChoice } from "./stored-choice";

export const FRAMEWORKS = ["react", "vue", "svelte"] as const;
export type Framework = (typeof FRAMEWORKS)[number];

export const DEFAULT_FRAMEWORK: Framework = "react";

export const FRAMEWORK_LABELS: Record<Framework, string> = {
	react: "React",
	vue: "Vue",
	svelte: "Svelte",
};

export const FRAMEWORK_PACKAGES: Record<Framework, string> = {
	react: "@senly/react",
	vue: "@senly/vue",
	svelte: "@senly/svelte",
};

// Light shades are darkened brand colours that keep 4.5:1 on white; dark ones are the brand colours.
export const FRAMEWORK_COLORS: Record<
	Framework,
	{ light: string; dark: string }
> = {
	react: { light: "#087ea4", dark: "#61dafb" },
	vue: { light: "#24804f", dark: "#42b883" },
	svelte: { light: "#d43500", dark: "#ff3e00" },
};

/** The docs' framework code tabs use these lowercase ids as tab values, so both share one choice. */
export const FRAMEWORK_CHOICE = createStoredChoice({
	key: "senly-fw",
	values: FRAMEWORKS,
	attribute: "fw",
});
