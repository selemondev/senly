import { Dialog, DialogContent, DialogTitle } from "@senly/ui/dialog";
import type { ReactElement, RefObject } from "react";

import type { Theme } from "../lib/theme";

/**
 * Appearance, picked from previews rather than flipped with a switch.
 *
 * Modelled on Drizzle Studio's Personalization dialog: a titled surface whose
 * themes are chosen from labelled miniatures of the product, with the current
 * one ringed. A card shows what you are choosing; a toggle only tells you it
 * changed after the fact.
 *
 * Each miniature paints its own palette literally, not through the token
 * layer — the light card has to read as light while the dark theme is active,
 * which is exactly the case a `var(--senly-color-*)` reference cannot serve.
 */
const PALETTES: Record<
	Theme,
	{ bg: string; rail: string; line: string; text: string; accent: string }
> = {
	light: {
		bg: "#ffffff",
		rail: "#f7f7f8",
		line: "#e6e6e9",
		text: "#c8c8cf",
		accent: "#ff5800",
	},
	dark: {
		bg: "#131316",
		rail: "#19191d",
		line: "#2b2b34",
		text: "#3d3d47",
		accent: "#ff5800",
	},
};

const ThemePreview = ({ theme }: { theme: Theme }): ReactElement => {
	const palette = PALETTES[theme];
	return (
		<span
			className="studio-theme-card__preview"
			style={{ background: palette.bg }}
		>
			<span
				className="studio-theme-card__rail"
				style={{ background: palette.rail, borderColor: palette.line }}
			>
				<span
					className="studio-theme-card__chip"
					style={{ background: palette.accent }}
				/>
				{[0, 1, 2, 3].map((row) => (
					<span
						key={row}
						className="studio-theme-card__line"
						style={{ background: palette.text }}
					/>
				))}
			</span>
			<span className="studio-theme-card__body">
				{[0, 1, 2, 3, 4].map((row) => (
					<span
						key={row}
						className="studio-theme-card__row"
						style={{ borderColor: palette.line }}
					>
						<span
							className="studio-theme-card__cell"
							style={{ background: palette.text }}
						/>
						<span
							className="studio-theme-card__cell studio-theme-card__cell--wide"
							style={{ background: palette.text }}
						/>
					</span>
				))}
			</span>
		</span>
	);
};

export const PersonalizationDialog = ({
	open,
	onOpenChange,
	theme,
	onSelectTheme,
	finalFocus,
}: {
	open: boolean;
	onOpenChange: (next: boolean) => void;
	theme: Theme;
	onSelectTheme: (next: Theme) => void;
	/** Where focus lands on close: the row that opened it is gone by then. */
	finalFocus: RefObject<HTMLElement | null>;
}): ReactElement => (
	<Dialog open={open} onOpenChange={onOpenChange}>
		<DialogContent className="studio-personalization" finalFocus={finalFocus}>
			<DialogTitle>Personalization</DialogTitle>

			<section className="studio-personalization__section">
				<h3 className="studio-personalization__heading">Themes</h3>
				<div className="studio-theme-cards">
					{(["light", "dark"] as const).map((option) => (
						<button
							key={option}
							type="button"
							className="studio-theme-card"
							aria-pressed={theme === option}
							data-selected={theme === option ? "true" : undefined}
							onClick={() => {
								onSelectTheme(option);
							}}
						>
							<ThemePreview theme={option} />
							<span className="studio-theme-card__label">
								{option === "light" ? "Light" : "Dark"}
							</span>
						</button>
					))}
				</div>
			</section>
		</DialogContent>
	</Dialog>
);
