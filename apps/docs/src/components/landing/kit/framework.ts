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
	react: "@senlys/react@next",
	vue: "@senlys/vue@next",
	svelte: "@senlys/svelte@next",
};

export const FRAMEWORK_COLORS: Record<
	Framework,
	{ light: string; dark: string }
> = {
	react: { light: "#087ea4", dark: "#61dafb" },
	vue: { light: "#24804f", dark: "#42b883" },
	svelte: { light: "#d43500", dark: "#ff3e00" },
};

export const FRAMEWORK_CHOICE = createStoredChoice({
	key: "senly-fw",
	values: FRAMEWORKS,
	attribute: "fw",
});
