interface ImportMetaEnv {
	/** Router basepath; defaults to "/". */
	readonly VITE_STUDIO_BASEPATH?: string;
	/** "hash" keeps routes in the fragment, for hosts that cannot rewrite every path to index.html. */
	readonly VITE_STUDIO_HISTORY?: "hash" | "browser";
	/** Opens the API Reference at this URL in the same tab; pairing is then shared through sessionStorage. */
	readonly VITE_STUDIO_REFERENCE_URL?: string;
}
