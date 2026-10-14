import * as z from "zod";

export type Pairing = { token: string; port: number };

const STORAGE_KEY = "senly-studio.pairing";

const CREDENTIAL_PARAMS = ["token", "port"] as const;

const pairingSchema = z.object({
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
	} catch {}
	const parsed = pairingSchema.safeParse(decoded);
	if (!parsed.success) {
		storage.removeItem(STORAGE_KEY);
		return null;
	}
	return parsed.data;
};

export const stripCredentialParams = (hash: string): string => {
	const params = new URLSearchParams(hash.replace(/^#/, ""));
	for (const key of CREDENTIAL_PARAMS) params.delete(key);
	const rest = params.toString();
	return rest === "" ? "" : `#${rest}`;
};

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
