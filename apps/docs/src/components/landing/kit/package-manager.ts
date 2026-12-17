"use client";

import { PACKAGE_MANAGER_CHOICE, type PackageManager } from "./install-command";
import { createStoredChoiceHook } from "./use-stored-choice";

export {
	installCommand,
	PACKAGE_MANAGERS,
	type PackageManager,
} from "./install-command";

export const DEFAULT_MANAGER: PackageManager = "npm";

export const usePackageManager = createStoredChoiceHook(
	PACKAGE_MANAGER_CHOICE,
	DEFAULT_MANAGER,
);
