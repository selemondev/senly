const THEME_KEY = "theme";
const DEFAULT_THEME = "light";

const getItem = Storage.prototype.getItem;
Storage.prototype.getItem = function (this: Storage, key: string) {
	const value = getItem.call(this, key);
	return value === null && key === THEME_KEY && this === window.localStorage
		? DEFAULT_THEME
		: value;
};
