import { fileURLToPath } from "node:url";

import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

const WALLET_SUBPATHS = [
	"@senly/billing-core/wallets/evm",
	"@senly/billing-core/wallets/walletconnect",
	"@senly/billing-core/wallets/solana",
	"@senly/billing-core/wallets/tron",
];

export default defineConfig({
	plugins: [vue()],
	build: {
		target: "esnext",
		sourcemap: true,
		emptyOutDir: false,
		lib: {
			entry: {
				index: fileURLToPath(new URL("./src/index.ts", import.meta.url)),
				"wallets/evm": fileURLToPath(
					new URL("./src/wallets/evm.ts", import.meta.url),
				),
				"wallets/walletconnect": fileURLToPath(
					new URL("./src/wallets/walletconnect.ts", import.meta.url),
				),
				"wallets/solana": fileURLToPath(
					new URL("./src/wallets/solana.ts", import.meta.url),
				),
				"wallets/tron": fileURLToPath(
					new URL("./src/wallets/tron.ts", import.meta.url),
				),
			},
			formats: ["es"],
			fileName: (_format, name) => `${name}.js`,
		},
		rollupOptions: {
			external: (id) =>
				WALLET_SUBPATHS.includes(id) ||
				(!id.startsWith(".") && !id.startsWith("/")),
		},
	},
});
