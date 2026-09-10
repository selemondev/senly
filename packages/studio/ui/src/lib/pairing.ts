import * as z from "zod";

/**
 * Pairing credentials handed to the UI by the connector's printed URL:
 * `https://studio.senly.app/#token=<base64url-32B>&port=<4983-4993>`.
 *
 * The token arrives in the hash fragment, which browsers never send to the
 * hosted origin, so it cannot reach our server logs. Once captured it lives
 * in `sessionStorage` (not localStorage: the connector rotates the token on
 * every run, so surviving the tab buys nothing and widens exposure) and the
 * hash is stripped from the address bar so it stays out of screenshots,
 * shared links and the browser history entry.
 */
export type Pairing = { token: string; port: number };

const STORAGE_KEY = "senly-studio.pairing";

const pairingSchema = z.object({
	// randomBytes(32).toString("base64url") — 43 chars, URL-safe alphabet.
	token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
	port: z.coerce.number().int().min(4983).max(4993),
});

const readHashPairing = (hash: string): Pairing | null => {
	const params = new URLSearchParams(hash.replace(/^#/, ""));
	const token = params.get("token");
	const port = params.get("port");
	if (token === null || port === null) return null;
	const parsed = pairingSchema.safeParse({ token, port });
	return parsed.success ? parsed.data : null;
};

const readStoredPairing = (storage: Storage): Pairing | null => {
	const raw = storage.getItem(STORAGE_KEY);
	if (raw === null) return null;
	const parsed = pairingSchema.safeParse(JSON.parse(raw));
	if (!parsed.success) {
		storage.removeItem(STORAGE_KEY);
		return null;
	}
	return parsed.data;
};

/**
 * Capture pairing from the URL hash (preferring a fresh hash over a stored
 * session), persist it, and strip the hash. Safe to call more than once.
 */
export const capturePairing = (input: {
	location: Pick<Location, "hash" | "pathname" | "search">;
	storage: Storage;
	stripHash: () => void;
}): Pairing | null => {
	const fromHash = readHashPairing(input.location.hash);
	if (fromHash !== null) {
		input.storage.setItem(STORAGE_KEY, JSON.stringify(fromHash));
		input.stripHash();
		return fromHash;
	}
	return readStoredPairing(input.storage);
};

export const clearPairing = (storage: Storage): void => {
	storage.removeItem(STORAGE_KEY);
};

/** Browser-bound wrapper: reads `location.hash` and rewrites the URL in place. */
export const capturePairingFromBrowser = (): Pairing | null =>
	capturePairing({
		location: window.location,
		storage: window.sessionStorage,
		stripHash: () => {
			window.history.replaceState(
				null,
				"",
				`${window.location.pathname}${window.location.search}`,
			);
		},
	});
