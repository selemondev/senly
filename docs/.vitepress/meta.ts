/* Texts */
export const senlyName = "Senly";
export const senlyShortName = "Senly";
export const senlyDescription = "Billing infrastructure for mobile money.";

/* vitepress head */
export const ogUrl = "https://senly.app/";
export const ogImage = `${ogUrl}og-senly.png`;

/* GitHub links */
export const github = "https://github.com/selemondev/senly";
export const releases = `${github}/releases`;

/* PWA runtime caching urlPattern regular expressions */
// eslint-disable-next-line prefer-regex-literals
export const githubusercontentRegex = new RegExp(
	"^https://((i.ibb.co)|((raw|user-images).githubusercontent.com))/.*",
	"i",
);
