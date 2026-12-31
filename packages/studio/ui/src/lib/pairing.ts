import * as z from "zod";

type LocalPairing = { token: string; port: number };
export type Pairing = LocalPairing | { token: "cloudflare-access"; port: null };

export const usesCloudflareAccess = (): boolean =>
	typeof document !== "undefined" &&
	document.head?.querySelector(
		'meta[name="senly-studio"][content="production"]',
	) != null;

export const signOut = () => window.location.assign("/cdn-cgi/access/logout");

export const stripCredentialParams = (hash: string) => {
	const params = new URLSearchParams(hash.replace(/^#/, ""));
	params.delete("token");
	params.delete("port");
	const rest = params.toString();
	return rest === "" ? "" : "#" + rest;
};

const STORAGE_KEY = "senly-studio.pairing";

const pairingSchema = z.object({
	token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
	port: z.coerce.number().int().min(4983).max(4993),
});

const readHashPairing = (hash: string): LocalPairing | null => {
	const params = new URLSearchParams(hash.replace(/^#/, ""));
	const token = params.get("token");
	const port = params.get("port");
	if (token === null || port === null) return null;
	const parsed = pairingSchema.safeParse({ token, port });
	return parsed.success ? parsed.data : null;
};

export const parsePairingLink = (link: string): LocalPairing | null => {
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

export const capturePairingFromBrowser = (): Pairing | null => {
	const stripHash = () => {
		window.history.replaceState(
			null,
			"",
			window.location.pathname +
				window.location.search +
				stripCredentialParams(window.location.hash),
		);
	};
	if (usesCloudflareAccess()) {
		const params = new URLSearchParams(window.location.hash.slice(1));
		if (params.has("token") || params.has("port")) stripHash();
		return { token: "cloudflare-access", port: null };
	}
	return capturePairing({
		location: window.location,
		storage: window.sessionStorage,
		stripHash,
	});
};
