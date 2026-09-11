import * as z from "zod";

/**
 * Pairing credentials handed to the reference by the connector's printed URL:
 * `http://127.0.0.1:<port>/reference/#token=<base64url-32B>&port=<4983-4993>`.
 *
 * The token rides the hash fragment, which browsers never send to a server, so
 * it cannot reach access logs. Once captured it lives in `sessionStorage` (not
 * localStorage: the connector rotates the token on every run, so surviving the
 * tab buys nothing and widens exposure) and the credential parameters are
 * stripped from the address bar so the token stays out of screenshots, shared
 * deep links and the browser history entry.
 *
 * The storage key is the shell's, deliberately: served from the connector both
 * surfaces share an origin, so pairing the dashboard also pairs the reference.
 */
export type Pairing = { token: string; port: number };

const STORAGE_KEY = "senly-studio.pairing";

const CREDENTIAL_PARAMS = ["token", "port"] as const;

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
	let decoded: unknown = null;
	try {
		decoded = JSON.parse(raw);
	} catch {
		// A hand-edited or half-written entry is indistinguishable from none.
	}
	const parsed = pairingSchema.safeParse(decoded);
	if (!parsed.success) {
		storage.removeItem(STORAGE_KEY);
		return null;
	}
	return parsed.data;
};

/**
 * Drop only the credential parameters, so a link that carries both pairing and
 * an operation deep link (`#token=…&port=…&op=CreateCustomer`) keeps routing to
 * that operation after the token is banked.
 */
export const stripCredentialParams = (hash: string): string => {
	const params = new URLSearchParams(hash.replace(/^#/, ""));
	for (const key of CREDENTIAL_PARAMS) params.delete(key);
	const rest = params.toString();
	return rest === "" ? "" : `#${rest}`;
};

/**
 * Capture pairing from the URL hash (preferring a fresh hash over a stored
 * session), persist it, and strip the credentials. Safe to call more than once.
 */
export const capturePairing = (input: {
	location: Pick<Location, "hash" | "pathname" | "search">;
	storage: Storage;
	stripCredentials: () => void;
}): Pairing | null => {
	const fromHash = readHashPairing(input.location.hash);
	if (fromHash !== null) {
		input.storage.setItem(STORAGE_KEY, JSON.stringify(fromHash));
		input.stripCredentials();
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
		stripCredentials: () => {
			window.history.replaceState(
				null,
				"",
				`${window.location.pathname}${window.location.search}${stripCredentialParams(
					window.location.hash,
				)}`,
			);
		},
	});
