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
	/** Forget the stored pairing so the UI asks to be paired again. */
	unpair: () => void;
};

const SessionContext = createContext<SessionValue | null>(null);

export const SessionProvider = ({ children }: { children: ReactNode }) => {
	// A fresh hash wins over the stored session, the hash is stripped, and the
	// credentials survive reloads through sessionStorage.
	const [pairing, setPairing] = useState<Pairing | null>(
		capturePairingFromBrowser,
	);

	// Opening a new pairing link from an already-open Studio is a hash-only
	// navigation: the document never reloads, so re-pairing has to be driven
	// from the event or a stale token would keep failing forever.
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
