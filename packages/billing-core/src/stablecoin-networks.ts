import { networkBrandId } from "./funding-assets";
import type { NetworkLogo } from "./networks";

const ETHEREUM_MARK: NetworkLogo = {
	viewBox: "420 80 1080 1760",
	paths: [
		{
			fill: "#8a92b2",
			d: "M959.8 80.7 420.1 976.3 959.8 731z",
		},
		{
			fill: "#62688f",
			d: "M959.8 731 420.1 976.3l539.7 319.1z",
		},
		{
			fill: "#62688f",
			d: "M1499.6 976.3 959.8 80.7V731z",
		},
		{
			fill: "#454a75",
			d: "m959.8 1295.4 539.8-319.1L959.8 731z",
		},
		{
			fill: "#8a92b2",
			d: "m420.1 1078.7 539.7 760.6v-441.7z",
		},
		{
			fill: "#62688f",
			d: "M959.8 1397.6v441.7l540.1-760.6z",
		},
	],
};

const BASE_MARK: NetworkLogo = {
	viewBox: "0 0 1280 1280",
	paths: [
		{
			fill: "#0000ff",
			d: "M0,101.12c0-34.64,0-51.95,6.53-65.28,6.25-12.76,16.56-23.07,29.32-29.32C49.17,0,66.48,0,101.12,0h1077.76c34.63,0,51.96,0,65.28,6.53,12.75,6.25,23.06,16.56,29.32,29.32,6.52,13.32,6.52,30.64,6.52,65.28v1077.76c0,34.63,0,51.96-6.52,65.28-6.26,12.75-16.57,23.06-29.32,29.32-13.32,6.52-30.65,6.52-65.28,6.52H101.12c-34.64,0-51.95,0-65.28-6.52-12.76-6.26-23.07-16.57-29.32-29.32-6.53-13.32-6.53-30.65-6.53-65.28V101.12Z",
		},
	],
};

const SOLANA_MARK: NetworkLogo = {
	viewBox: "0 0 101 88",
	gradients: [
		{
			id: "solana-mark",
			x1: "8.52558",
			y1: "90.0973",
			x2: "88.9933",
			y2: "-3.01622",
			stops: [
				{ offset: "0.08", color: "#9945FF" },
				{ offset: "0.3", color: "#8752F3" },
				{ offset: "0.5", color: "#5497D5" },
				{ offset: "0.6", color: "#43B4CA" },
				{ offset: "0.72", color: "#28E0B9" },
				{ offset: "0.97", color: "#19FB9B" },
			],
		},
	],
	paths: [
		{
			fill: "url(#solana-mark)",
			d: "M100.48 69.3817L83.8068 86.8015C83.4444 87.1799 83.0058 87.4816 82.5185 87.6878C82.0312 87.894 81.5055 88.0003 80.9743 88H1.93563C1.55849 88 1.18957 87.8926 0.874202 87.6912C0.558829 87.4897 0.31074 87.2029 0.160416 86.8659C0.0100923 86.529 -0.0359181 86.1566 0.0280382 85.7945C0.0919944 85.4324 0.263131 85.0964 0.520422 84.8278L17.2061 67.408C17.5676 67.0306 18.0047 66.7295 18.4904 66.5234C18.9762 66.3172 19.5002 66.2104 20.0301 66.2095H99.0644C99.4415 66.2095 99.8104 66.3169 100.126 66.5183C100.441 66.7198 100.689 67.0067 100.84 67.3436C100.99 67.6806 101.036 68.0529 100.972 68.415C100.908 68.7771 100.737 69.1131 100.48 69.3817ZM83.8068 34.3032C83.4444 33.9248 83.0058 33.6231 82.5185 33.4169C82.0312 33.2108 81.5055 33.1045 80.9743 33.1048H1.93563C1.55849 33.1048 1.18957 33.2121 0.874202 33.4136C0.558829 33.6151 0.31074 33.9019 0.160416 34.2388C0.0100923 34.5758 -0.0359181 34.9482 0.0280382 35.3103C0.0919944 35.6723 0.263131 36.0083 0.520422 36.277L17.2061 53.6968C17.5676 54.0742 18.0047 54.3752 18.4904 54.5814C18.9762 54.7875 19.5002 54.8944 20.0301 54.8952H99.0644C99.4415 54.8952 99.8104 54.7879 100.126 54.5864C100.441 54.3849 100.689 54.0981 100.84 53.7612C100.99 53.4242 101.036 53.0518 100.972 52.6897C100.908 52.3277 100.737 51.9917 100.48 51.723L83.8068 34.3032ZM1.93563 21.7905H80.9743C81.5055 21.7907 82.0312 21.6845 82.5185 21.4783C83.0058 21.2721 83.4444 20.9704 83.8068 20.592L100.48 3.17219C100.737 2.90357 100.908 2.56758 100.972 2.2055C101.036 1.84342 100.99 1.47103 100.84 1.13408C100.689 0.79713 100.441 0.510296 100.126 0.308823C99.8104 0.107349 99.4415 1.24074e-05 99.0644 0L20.0301 0C19.5002 0.000878397 18.9762 0.107699 18.4904 0.313848C18.0047 0.519998 17.5676 0.821087 17.2061 1.19848L0.524723 18.6183C0.267681 18.8866 0.0966198 19.2223 0.0325185 19.5839C-0.0315829 19.9456 0.0140624 20.3177 0.163856 20.6545C0.31365 20.9913 0.561081 21.2781 0.875804 21.4799C1.19053 21.6817 1.55886 21.7896 1.93563 21.7905Z",
		},
	],
};

const ARBITRUM_MARK: NetworkLogo = {
	viewBox: "0 0 1080 1218.5",
	paths: [
		{
			fill: "#213147",
			d: "M41 370.4v477.7A85 85 0 0 0 83.7 922l413.7 238.9a86 86 0 0 0 85.3 0L996.4 922a85 85 0 0 0 42.7-73.9V370.4a85 85 0 0 0-42.7-73.9L582.7 57.6a86 86 0 0 0-85.3 0L83.6 296.5A85 85 0 0 0 41 370.4",
		},
		{
			fill: "#12aaff",
			d: "m630.3 701.9-59 161.8a21 21 0 0 0 0 13.9L672.8 1156l117.4-67.8-140.9-386.3a10.1 10.1 0 0 0-19 0",
		},
		{
			fill: "#12aaff",
			d: "M748.6 429.8a10.1 10.1 0 0 0-19 0l-59 161.8a21 21 0 0 0 0 13.9l166.3 455.8 117.4-67.8z",
		},
		{
			fill: "#9dcced",
			d: "M540 75.5q4.4 0 8.4 2.2l447.7 258.5c5.2 3 8.4 8.6 8.4 14.5v516.9c0 6-3.2 11.5-8.4 14.5l-447.7 258.5a17 17 0 0 1-8.4 2.2q-4.4 0-8.4-2.2L83.9 882.3c-5.2-3-8.4-8.6-8.4-14.5v-517c0-6 3.2-11.5 8.4-14.5L531.6 77.8q4-2.3 8.4-2.3M540 0a92 92 0 0 0-46.2 12.4L46.2 270.8a92 92 0 0 0-46.2 80v516.9c0 33 17.6 63.5 46.2 80l447.7 258.5a93 93 0 0 0 92.4 0L1034 947.7a92 92 0 0 0 46.2-80V350.8c0-33-17.6-63.5-46.2-80L586.2 12.4A92 92 0 0 0 540 0",
		},
		{
			fill: "#213147",
			d: "m243.9 1061.9 41.2-112.8L368 1018l-77.5 70.8z",
		},
		{
			fill: "#ffffff",
			d: "M502.3 313.8H388.8c-8.5 0-16.1 5.3-19 13.3l-243.3 667 117.4 67.8 267.9-734.5a10 10 0 0 0-9.5-13.6",
		},
		{
			fill: "#ffffff",
			d: "M700.9 313.8H587.4c-8.5 0-16.1 5.3-19 13.3l-277.8 761.6 117.4 67.8 302.4-829.1a10 10 0 0 0-9.5-13.6",
		},
	],
};

const OPTIMISM_MARK: NetworkLogo = {
	viewBox: "841 529 817 817",
	paths: [
		{
			fill: "#ff0421",
			d: "M1249.5 529a408.5 408.5 0 1 0 0 817 408.5 408.5 0 1 0 0-817",
		},
		{
			fill: "#fafaf9",
			d: "M1441.2 816.8H1295l-34.4 244h70l8.3-59.2h79.6c71.9 0 107.7-28.8 115.8-90.5 8.4-63.6-21.7-94.3-93.1-94.3m22.2 90c-2.9 26.2-18 37.7-48 37.7H1347l9.9-70.5h71.6c27.3 0 37.5 9.2 34.9 32.8m-340.8-95.7c-95.3 0-145.2 40-157 125.7-11.9 87.7 29.2 129.6 126.9 129.6s145-40 156.7-125.7c12-87.7-29-129.6-126.6-129.6m55.4 125.7c-6.4 48.4-30.8 70-81.7 70-47.7 0-65.6-19-59.4-66.1 6.4-48.6 31.3-70 81.6-70 50.4 0 65.7 19.2 59.5 66.1",
		},
	],
};

const POLYGON_MARK: NetworkLogo = {
	viewBox: "15 40 470 420",
	paths: [
		{
			fill: "#7b3fe4",
			d: "m364 335 111.6-64.3c5.9-3.4 9.5-9.8 9.5-16.6V125.3c0-6.8-3.6-13.2-9.5-16.6L364 44.3a19 19 0 0 0-19.1 0l-111.6 64.4a19 19 0 0 0-9.5 16.6v230.2l-78.3 45.1-78.2-45.1V265l78.2-45.1 51.6 29.8v-60.6l-42-24.3a19 19 0 0 0-19.1 0L24.4 229.3A19 19 0 0 0 15 246v128.8c0 6.8 3.6 13.2 9.5 16.6L136 455.7a19 19 0 0 0 19.1 0l111.6-64.4c5.9-3.4 9.5-9.8 9.5-16.6V144.5l1.4-.8 76.9-44.3 78.2 45.2v90.3L354.5 280l-51.6-29.7v60.6l42 24.2a19 19 0 0 0 19.1 0Z",
		},
	],
};

const USDC_MARK: NetworkLogo = {
	viewBox: "1 1 94 94",
	paths: [
		{
			fill: "#0b53bf",
			d: "M48 95a47 47 0 1 0 0-94 47 47 0 0 0 0 94",
		},
		{
			fill: "#ffffff",
			d: "M56.5 13.8v6a29.4 29.4 0 0 1 0 56.4v6a35.2 35.2 0 0 0 0-68.4",
		},
		{
			fill: "#ffffff",
			d: "M18.6 48c0-13.3 8.9-24.5 21-28.2v-6a35.2 35.2 0 0 0 0 68.4v-6c-12.1-3.6-21-14.9-21-28.2",
		},
		{
			fill: "#ffffff",
			d: "M60.6 54.6c0-12-18.8-7.1-18.8-13.8 0-2.3 2-3.9 5.6-3.9 4.3 0 5.8 2.1 6.3 5h6q-1-8.2-8.8-9.7v-4.8h-5.8V32c-5.6.7-9.2 4-9.2 8.8C36 53 54.8 48.4 54.8 55c0 2.5-2.4 4.1-6.4 4.1-5.3 0-7-2.3-7.7-5.5H35q.8 9 10.2 10.4v4.7h5.8V64c6-.8 9.7-4.3 9.7-9.4",
		},
	],
};

const USDT_MARK: NetworkLogo = {
	viewBox: "0 0 800 800",
	paths: [
		{
			fill: "#009393",
			d: "M400 0a400 400 0 1 0 0 800 400 400 0 1 0 0-800",
		},
		{
			fill: "#ffffff",
			fillRule: "evenodd",
			d: "M400.5 428.6c68.8 0 126.3-11.6 140.3-27.2-12-13.2-55-23.5-109.9-26.4v32.8a589 589 0 0 1-60.9 0V375c-54.8 2.9-98 13.2-109.9 26.4 14 15.6 71.6 27.2 140.4 27.2M522.7 274v45.2H431v31.3c64.5 3.4 112.9 17.1 113.2 33.6v34.4c-.3 16.5-48.7 30.3-113.2 33.6v77H370v-77c-64.4-3.3-112.8-17-113.2-33.6v-34.4c.4-16.4 48.8-30.2 113.2-33.6v-31.3h-91.8V274zm-280.6-72h322.2c7.7 0 14.8 4 18.6 10.6L676.8 374a21 21 0 0 1-3.5 25.7L414.9 651.8a21.7 21.7 0 0 1-30.2 0l-258-251.9a21 21 0 0 1-3.2-26.2l100.3-161.5c4-6.2 10.9-10 18.4-10",
		},
	],
};

export const WALLETCONNECT_LOGO: NetworkLogo = {
	viewBox: "0 0 400 400",
	paths: [
		{
			fill: "#3396ff",
			stroke: "#66b1ff",
			strokeWidth: "1",
			d: "M200 .5a199.5 199.5 0 1 0 0 399 199.5 199.5 0 1 0 0-399z",
		},
		{
			fill: "#ffffff",
			d: "M122.5 149a111.6 111.6 0 0 1 155 0l5.1 5c2.2 2 2.2 5.5 0 7.5L265 178.7c-1 1-2.8 1-3.9 0l-7-6.9a78 78 0 0 0-108.2 0l-7.5 7.4c-1.1 1-2.8 1-4 0L117 162a5 5 0 0 1 0-7.5zM314 184.5l15.7 15.3c2.1 2 2.1 5.5 0 7.5l-70.7 69c-2.1 2-5.6 2-7.8 0l-50.1-49q-1-.8-2 0l-50.1 49c-2.2 2-5.7 2-7.8 0l-70.7-69a5 5 0 0 1 0-7.5l15.7-15.3c2.1-2 5.6-2 7.7 0l50.2 49q1 .6 2 0l50.1-49c2.2-2 5.6-2 7.8 0l50.2 49c.5.4 1.4.4 1.9 0l50.2-49c2.1-2 5.6-2 7.7 0",
		},
	],
};

export const PHANTOM_LOGO: NetworkLogo = {
	viewBox: "0 0 128 128",
	paths: [
		{ fill: "#ab9ff2", d: "M0 0h128v128H0z" },
		{
			fill: "#fffdf8",
			fillRule: "evenodd",
			d: "M55.6416 82.1477C50.8744 89.4525 42.8862 98.6966 32.2568 98.6966C27.232 98.6966 22.4004 96.628 22.4004 87.6424C22.4004 64.7584 53.6445 29.3335 82.6339 29.3335C99.1257 29.3335 105.697 40.7755 105.697 53.7689C105.697 70.4471 94.8739 89.5171 84.1156 89.5171C80.7013 89.5171 79.0264 87.6424 79.0264 84.6688C79.0264 83.8931 79.1552 83.0527 79.4129 82.1477C75.7409 88.4182 68.6546 94.2361 62.0192 94.2361C57.1877 94.2361 54.7397 91.1979 54.7397 86.9314C54.7397 85.3799 55.0618 83.7638 55.6416 82.1477ZM80.6133 53.3182C80.6133 57.1044 78.3795 58.9975 75.8806 58.9975C73.3438 58.9975 71.1479 57.1044 71.1479 53.3182C71.1479 49.532 73.3438 47.6389 75.8806 47.6389C78.3795 47.6389 80.6133 49.532 80.6133 53.3182ZM94.8102 53.3184C94.8102 57.1046 92.5763 58.9977 90.0775 58.9977C87.5407 58.9977 85.3447 57.1046 85.3447 53.3184C85.3447 49.5323 87.5407 47.6392 90.0775 47.6392C92.5763 47.6392 94.8102 49.5323 94.8102 53.3184Z",
		},
	],
};

const TRON_MARK: NetworkLogo = {
	viewBox: "40 36 328 340",
	paths: [
		{
			fill: "#ea0029",
			d: "M281.47,79.08L51.81,46.8l128.27,317.5,176.81-226.3-75.42-58.92ZM314.13,133.86l-74.64,15.97,38.82-43.95,35.81,27.98ZM254.05,98.51l-47.91,54.24-95.16-74.34,143.07,20.11ZM177.86,297.25L96.79,96.58l98.47,76.93-17.39,123.74ZM200.7,300.45l17.21-122.43,94.19-20.15-111.39,142.58Z",
		},
	],
};

/** Network ids that have a stablecoin network mark. */
export type StablecoinNetworkLogoId =
	| "ethereum"
	| "base"
	| "arbitrum"
	| "optimism"
	| "polygon"
	| "ethereum-sepolia"
	| "base-sepolia"
	| "arbitrum-sepolia"
	| "optimism-sepolia"
	| "polygon-amoy"
	| "eip155:31337"
	| "solana"
	| "tron";

/** Brand marks for each stablecoin network; testnets share their mainnet mark. */
export const STABLECOIN_NETWORK_LOGOS: Record<
	StablecoinNetworkLogoId,
	NetworkLogo
> = {
	ethereum: ETHEREUM_MARK,
	base: BASE_MARK,
	arbitrum: ARBITRUM_MARK,
	optimism: OPTIMISM_MARK,
	polygon: POLYGON_MARK,
	"ethereum-sepolia": ETHEREUM_MARK,
	"base-sepolia": BASE_MARK,
	"arbitrum-sepolia": ARBITRUM_MARK,
	"optimism-sepolia": OPTIMISM_MARK,
	"polygon-amoy": POLYGON_MARK,
	"eip155:31337": ETHEREUM_MARK,
	solana: SOLANA_MARK,
	tron: TRON_MARK,
};

/** Token marks for each supported stablecoin. */
export const STABLECOIN_ASSET_LOGOS: Record<"USDC" | "USDT", NetworkLogo> = {
	USDC: USDC_MARK,
	USDT: USDT_MARK,
};

const NETWORK_LOGO_BY_ID = new Map(Object.entries(STABLECOIN_NETWORK_LOGOS));
const ASSET_LOGO_BY_SYMBOL = new Map(Object.entries(STABLECOIN_ASSET_LOGOS));

/** Returns the network mark for a stablecoin network id, or null when unknown. */
export function stablecoinNetworkLogo(id: string): NetworkLogo | null {
	return NETWORK_LOGO_BY_ID.get(networkBrandId(id)) ?? null;
}

/** Returns the token mark for a stablecoin symbol, or null when unknown. */
export function stablecoinAssetLogo(symbol: string): NetworkLogo | null {
	return ASSET_LOGO_BY_SYMBOL.get(symbol) ?? null;
}

const NEUTRAL_BRAND_COLOR = "#71717A";

const NETWORK_COLOR_BY_ID = new Map<string, string>([
	["ethereum", "#627EEA"],
	["base", "#0052FF"],
	["arbitrum", "#28A0F0"],
	["optimism", "#FF0420"],
	["polygon", "#7B3FE4"],
	["solana", "#9945FF"],
	["ethereum-sepolia", "#627EEA"],
	["base-sepolia", "#0052FF"],
	["arbitrum-sepolia", "#28A0F0"],
	["optimism-sepolia", "#FF0420"],
	["polygon-amoy", "#7B3FE4"],
	["eip155:31337", "#627EEA"],
	["tron", "#EA0029"],
]);

const NETWORK_COLOR_BY_LOGO = new Map(
	Array.from(
		NETWORK_LOGO_BY_ID,
		([id, logo]) => [logo, NETWORK_COLOR_BY_ID.get(id)] as const,
	),
);

export function networkLogoColor(logo: NetworkLogo) {
	return NETWORK_COLOR_BY_LOGO.get(logo);
}

const ASSET_COLOR_BY_SYMBOL = new Map<string, string>([
	["USDC", "#2775CA"],
	["USDT", "#26A17B"],
]);

/** Returns the brand colour for a stablecoin network id, or a neutral grey when unknown. */
export function stablecoinNetworkColor(id: string): string {
	return NETWORK_COLOR_BY_ID.get(networkBrandId(id)) ?? NEUTRAL_BRAND_COLOR;
}

/** Returns the brand colour for a stablecoin symbol, or a neutral grey when unknown. */
export function stablecoinAssetColor(symbol: string): string {
	return ASSET_COLOR_BY_SYMBOL.get(symbol) ?? NEUTRAL_BRAND_COLOR;
}

/** Download source for each brand mark. */
export const STABLECOIN_LOGO_SOURCES: readonly {
	mark: string;
	url: string;
	checked: string;
}[] = [
	{
		mark: "ethereum",
		url: "https://ethereum.org/images/assets/svgs/eth-diamond-purple.svg",
		checked: "2026-11-18",
	},
	{
		mark: "tron",
		url: "https://tron.network/static/doc/%E6%A0%87%E5%BF%97%E4%B8%8E%E5%9B%BE%E5%BD%A2%E6%8C%87%E5%8D%97.zip",
		checked: "2026-12-01",
	},
	{
		mark: "base",
		url: "https://raw.githubusercontent.com/base/brand-kit/main/logo/TheSquare/Digital/Base_square_blue.svg",
		checked: "2026-11-18",
	},
	{
		mark: "solana",
		url: "https://solana.com/src/img/branding/solanaLogoMark.svg",
		checked: "2026-11-18",
	},
	{
		mark: "arbitrum",
		url: "https://raw.githubusercontent.com/OffchainLabs/arbitrum-docs/master/public/img/logo.svg",
		checked: "2026-11-18",
	},
	{
		mark: "optimism",
		url: "https://cdn.sanity.io/images/y6ka751a/production/f1133ac9c16e91a384121b8e590a584fa824d91c-2500x1875.svg",
		checked: "2026-11-18",
	},
	{
		mark: "polygon",
		url: "https://raw.githubusercontent.com/0xPolygon/polygon-token-assets/main/assets/brandAssets/polygon_icon_gradient_on_transparent.svg",
		checked: "2026-11-18",
	},
	{
		mark: "USDC",
		url: "https://raw.githubusercontent.com/circlefin/arc-commerce/master/public/usdc-logo.svg",
		checked: "2026-11-18",
	},
	{
		mark: "USDT",
		url: "https://tether.to/images/logoCircle.svg",
		checked: "2026-11-18",
	},
	{
		mark: "WalletConnect",
		url: "https://raw.githubusercontent.com/WalletConnect/walletconnect-assets/master/Icon/Blue%20(Default)/Icon.svg",
		checked: "2026-11-18",
	},
	{
		mark: "Phantom",
		url: "https://mintcdn.com/phantom-e50e2e68/tU9g5MXFXgx4l6Em/resources/images/Phantom_SVG_Icon.svg",
		checked: "2026-11-28",
	},
	{
		mark: "TronLink",
		url: "https://github.com/tronweb3/tronwallet-adapter/blob/main/packages/adapters/tronlink/src/adapter.ts",
		checked: "2026-11-28",
	},
];
