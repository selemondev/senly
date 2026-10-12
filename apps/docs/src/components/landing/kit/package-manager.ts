"use client";

import { PACKAGE_MANAGER_CHOICE, type PackageManager } from "./install-command";
import { createStoredChoiceHook } from "./use-stored-choice";

export {
	installCommand,
	PACKAGE_MANAGERS,
	type PackageManager,
} from "./install-command";

export const DEFAULT_MANAGER: PackageManager = "npm";

/** The visitor's package manager, shared with the docs' `senly-pm` code tabs. */
export const usePackageManager = createStoredChoiceHook(
	PACKAGE_MANAGER_CHOICE,
	DEFAULT_MANAGER,
);
