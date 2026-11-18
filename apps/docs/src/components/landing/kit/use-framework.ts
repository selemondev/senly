"use client";

import { DEFAULT_FRAMEWORK, FRAMEWORK_CHOICE } from "./framework";
import { createStoredChoiceHook } from "./use-stored-choice";

export const useFramework = createStoredChoiceHook(
	FRAMEWORK_CHOICE,
	DEFAULT_FRAMEWORK,
);
