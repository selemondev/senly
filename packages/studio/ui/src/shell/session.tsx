import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import type { ReactNode } from "react";

import { createConnectorClient } from "../lib/connector";
import type { ConnectorClient } from "../lib/connector";
import { capturePairingFromBrowser, clearPairing } from "../lib/pairing";
import type { Pairing } from "../lib/pairing";

export type StudioSession = { pairing: Pairing; client: ConnectorClient };

type SessionValue = {
	session: StudioSession | null;
	unpair: () => void;
};

const SessionContext = createContext<SessionValue | null>(null);

export const SessionProvider = ({ children }: { children: ReactNode }) => {
	const [pairing, setPairing] = useState<Pairing | null>(
		capturePairingFromBrowser,
	);

	// A pairing link opened in a live Studio is a hash-only navigation, so re-pairing must listen for it.
	useEffect(() => {
		const onHashChange = (): void => {
			const captured = capturePairingFromBrowser();
			if (captured !== null) setPairing(captured);
		};
		window.addEventListener("hashchange", onHashChange);
		return () => window.removeEventListener("hashchange", onHashChange);
	}, []);

	const unpair = useCallback(() => {
		clearPairing(window.sessionStorage);
		setPairing(null);
	}, []);

	const value = useMemo<SessionValue>(
		() => ({
			session:
				pairing === null
					? null
					: { pairing, client: createConnectorClient(pairing) },
			unpair,
		}),
		[pairing, unpair],
	);

	return (
		<SessionContext.Provider value={value}>{children}</SessionContext.Provider>
	);
};

export const useSession = (): SessionValue => {
	const value = useContext(SessionContext);
	if (value === null) {
		throw new Error("studio: useSession requires SessionProvider");
	}
	return value;
};
