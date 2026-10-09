// The reference's theme provider (next-themes) reads `theme`, the key the docs site on this origin also
// keeps its preference under, so a visitor with no stored choice gets light, as the demo Studio does,
// without writing the key and changing the docs site's own default.
const THEME_KEY = "theme";
const DEFAULT_THEME = "light";

// Storage's named-property setter would store an own `getItem` assignment as an item, so the prototype is patched.
const getItem = Storage.prototype.getItem;
Storage.prototype.getItem = function (this: Storage, key: string) {
	const value = getItem.call(this, key);
	return value === null && key === THEME_KEY && this === window.localStorage
		? DEFAULT_THEME
		: value;
};
