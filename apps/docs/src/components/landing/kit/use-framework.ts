"use client";

import { DEFAULT_FRAMEWORK, FRAMEWORK_CHOICE } from "./framework";
import { createStoredChoiceHook } from "./use-stored-choice";

/** The visitor's UI framework, shared with the docs' `senly-fw` code tabs. */
export const useFramework = createStoredChoiceHook(
	FRAMEWORK_CHOICE,
	DEFAULT_FRAMEWORK,
);
