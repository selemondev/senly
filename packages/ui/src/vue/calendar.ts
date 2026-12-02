/// <reference path="../styles.d.ts" />
import "./calendar.css";
import "../components/calendar.css";

export type {
	CalendarMode,
	CalendarSelected,
	DateRange,
	Matcher,
} from "./components/calendar";
export { default as Calendar } from "./components/Calendar.vue";
export type { CalendarProps } from "./components/Calendar.vue";
