import { useEffect } from "react";

import { fetchPlaygroundAuthorization } from "./connector.ts";
import { setPlaygroundAuthorization } from "./event-stream.ts";
import type { Pairing } from "./pairing.ts";

const REFRESH_LEAD_MS = 60_000;
const MIN_REFRESH_MS = 5_000;
const RETRY_MS = 15_000;

export const refreshDelayMs = (expiresAt: number | null, now: number) =>
	expiresAt === null
		? null
		: Math.max(MIN_REFRESH_MS, expiresAt - now - REFRESH_LEAD_MS);

export const usePlaygroundAuthorization = (pairing: Pairing): void => {
	useEffect(() => {
		if (pairing.port === null) return;
		let live = true;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const load = async (): Promise<void> => {
			let delay: number | null = RETRY_MS;
			try {
				const access = await fetchPlaygroundAuthorization(pairing);
				if (!live) return;
				setPlaygroundAuthorization(access.authorization);
				delay = refreshDelayMs(access.expiresAt, Date.now());
			} catch {
				if (!live) return;
			}
			if (delay !== null) timer = setTimeout(() => void load(), delay);
		};

		void load();
		return () => {
			live = false;
			if (timer !== undefined) clearTimeout(timer);
		};
	}, [pairing]);
};
