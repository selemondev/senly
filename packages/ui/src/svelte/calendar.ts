/// <reference path="../styles.d.ts" />
import "./calendar.css";
import "../components/calendar.css";
import type { ComponentProps } from "svelte";

import type CalendarComponent from "./components/calendar.svelte";

export { default as Calendar } from "./components/calendar.svelte";
export type {
	CalendarCaptionProps,
	CalendarFormatters,
} from "./components/calendar.svelte";
export type {
	CalendarMode,
	CalendarSelected,
	DateRange,
	DayOfWeek,
	Matcher,
} from "./components/calendar-utils.js";

export type CalendarProps = ComponentProps<typeof CalendarComponent>;
