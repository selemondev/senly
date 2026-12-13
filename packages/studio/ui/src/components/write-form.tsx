import { useLayoutEffect, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";

const invalidControl = [
	'input:not([type="hidden"],[type="checkbox"],[type="radio"])',
	"textarea",
	"select",
	'button[role="combobox"]',
	'button[aria-invalid="true"]',
	'[role="radio"]',
	'[role="checkbox"]',
].join(",");

const focusError = (form: HTMLFormElement): string => {
	const errors = form.querySelectorAll<HTMLElement>(
		'[data-slot="field-error"]',
	);
	for (const error of errors) {
		const field = error.closest('[data-slot="field"]');
		const controls = Array.from(
			(field ?? form).querySelectorAll<HTMLElement>(invalidControl),
		).filter(
			(item) =>
				!item.matches(
					':disabled, [aria-disabled="true"], [aria-hidden="true"]',
				),
		);
		const linked = controls.find((item) =>
			item.getAttribute("aria-describedby")?.split(/\s+/).includes(error.id),
		);
		const control =
			linked ??
			(field &&
				(controls.find(
					(item) => item.getAttribute("aria-invalid") === "true",
				) ??
					controls[0]));
		if (!control) continue;
		control.focus({ preventScroll: true });
		(field ?? control).scrollIntoView({ block: "nearest" });
		break;
	}
	if (!errors.length) return "";
	return errors.length === 1
		? "Check the highlighted field."
		: `Check the ${errors.length} highlighted fields.`;
};

export const WriteForm = ({
	children,
	submit,
	explicit = false,
	className = "",
}: {
	children: ReactNode;
	submit: () => void;
	explicit?: boolean;
	className?: string;
}): ReactElement => {
	const form = useRef<HTMLFormElement>(null);
	const [attempt, setAttempt] = useState(0);
	const [feedback, setFeedback] = useState("");

	useLayoutEffect(() => {
		if (attempt && form.current) setFeedback(focusError(form.current));
	}, [attempt]);

	return (
		<form
			ref={form}
			className={`studio-write-form ${className}`}
			noValidate
			method="post"
			onChange={() => setFeedback("")}
			onSubmit={(event) => {
				event.preventDefault();
				event.stopPropagation();
				if (event.target !== event.currentTarget) return;
				const button = event.currentTarget.querySelector(
					'button[type="submit"]',
				);
				if (
					!button ||
					button.matches(
						':disabled, [aria-disabled="true"], [aria-busy="true"]',
					)
				)
					return;
				setAttempt((value) => value + 1);
				submit();
			}}
			onKeyDown={(event) => {
				if (
					event.key !== "Enter" ||
					event.defaultPrevented ||
					event.nativeEvent.isComposing
				)
					return;
				const target = event.target;
				if (
					!(
						target instanceof HTMLInputElement ||
						target instanceof HTMLTextAreaElement
					) ||
					target.form !== event.currentTarget
				)
					return;
				if (
					target.getAttribute("role") === "combobox" ||
					target.getAttribute("aria-expanded") === "true"
				) {
					event.preventDefault();
					return;
				}
				if (event.ctrlKey || event.metaKey) {
					event.preventDefault();
					if (
						!event.repeat &&
						(!explicit ||
							target instanceof HTMLTextAreaElement ||
							event.currentTarget.querySelector("button[aria-keyshortcuts]"))
					)
						event.currentTarget.requestSubmit();
				} else if (
					target instanceof HTMLInputElement &&
					(explicit || event.repeat)
				) {
					event.preventDefault();
				}
			}}
		>
			{children}
			<span className="studio-visually-hidden" role="status" aria-atomic="true">
				<span key={attempt}>{feedback}</span>
			</span>
		</form>
	);
};
