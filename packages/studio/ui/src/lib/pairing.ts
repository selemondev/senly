import * as z from "zod";

export type Pairing = { token: string; port: number };

const STORAGE_KEY = "senly-studio.pairing";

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

export const parsePairingLink = (link: string): Pairing | null => {
	const text = link.trim();
	const hash = text.indexOf("#");
	return readHashPairing(hash === -1 ? text : text.slice(hash));
};

const readStoredPairing = (storage: Storage): Pairing | null => {
	const raw = storage.getItem(STORAGE_KEY);
	if (raw === null) return null;
	try {
		const parsed = pairingSchema.safeParse(JSON.parse(raw));
		if (parsed.success) return parsed.data;
	} catch {}
	storage.removeItem(STORAGE_KEY);
	return null;
};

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
