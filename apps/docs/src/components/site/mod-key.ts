export const MOD_KEY = {
	script: `if(/Windows|Linux/i.test(navigator.userAgent))document.documentElement.dataset.modKey="ctrl"`,
	css: `:root[data-mod-key="ctrl"] [data-mod-key-label="meta"],:root:not([data-mod-key="ctrl"]) [data-mod-key-label="ctrl"]{display:none}`,
};
