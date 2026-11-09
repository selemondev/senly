import { useState } from "react";

export type ConnectionCheck = { error: Error | null; at: Date };

export type ConnectionCheckState = {
	checking: boolean;
	lastCheck: ConnectionCheck | null;
	check: () => Promise<void>;
};

export const useConnectionCheck = (
	run: () => Promise<Error | null>,
): ConnectionCheckState => {
	const [checking, setChecking] = useState(false);
	const [lastCheck, setLastCheck] = useState<ConnectionCheck | null>(null);

	const check = async (): Promise<void> => {
		setChecking(true);
		let error: Error | null;
		try {
			error = await run();
		} catch (thrown) {
			error = thrown instanceof Error ? thrown : new Error(String(thrown));
		} finally {
			setChecking(false);
		}
		setLastCheck({ error, at: new Date() });
	};

	return { checking, lastCheck, check };
};

export const shownCheck = (
	manual: ConnectionCheck | null,
	polled: ConnectionCheck | null,
): ConnectionCheck | null => {
	if (polled === null) return manual;
	if (manual === null) return polled.error === null ? null : polled;
	return manual.at.getTime() >= polled.at.getTime() ? manual : polled;
};
