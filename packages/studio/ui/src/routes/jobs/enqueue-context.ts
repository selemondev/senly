import { createContext, createElement, useContext, useMemo } from "react";
import type { ReactElement, ReactNode } from "react";

import type { EnqueueInput } from "../../../../src/lanes/jobs/contract";

export type JobDraft = {
	queue?: string;
	name?: string;
	data?: EnqueueInput["data"];
	delayMs?: number;
	priority?: number;
	attempts?: number;
};

type EnqueueSheet = { open(draft?: JobDraft): void };

const EnqueueSheetContext = createContext<EnqueueSheet | null>(null);

export const EnqueueSheetProvider = ({
	open,
	children,
}: {
	open: (draft?: JobDraft) => void;
	children?: ReactNode;
}): ReactElement => {
	const value = useMemo<EnqueueSheet>(() => ({ open }), [open]);
	return createElement(EnqueueSheetContext.Provider, { value }, children);
};

export const useEnqueueSheet = (): EnqueueSheet => {
	const sheet = useContext(EnqueueSheetContext);
	if (sheet === null) {
		throw new Error("useEnqueueSheet must be used inside EnqueueSheetProvider");
	}
	return sheet;
};
