import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) =>
	readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

const css = read("src/styles/global.css");
const footer = read("src/components/Footer.astro");
const audioFooter = read("src/components/audio/AudioFooter.astro");

it("opts labelled icons into optical spacing without changing text-only buttons", () => {
	expect(css).toMatch(
		/\.site-button \{[^}]*min-height: 44px;[^}]*padding: \.55rem 1\.5rem;/,
	);
	expect(css).toContain(
		".site-button-trailing { padding-inline-end: var(--space-4); gap: var(--space-2); }",
	);
	expect(css).toContain(
		".site-button-leading { padding-inline-start: var(--space-4); gap: var(--space-2); }",
	);
	expect(css).toContain(".site-button-icon { flex-shrink: 0; }");
	expect(read("src/components/ContactForm.astro")).not.toContain(
		"site-button-trailing",
	);
});

it("uses consistent optical trailing icon treatment in both main and audio closing panels", () => {
	expect(footer).toContain(
		'class="site-button site-button-large site-button-trailing"',
	);
	expect(footer).toContain(
		'<span class="site-button-icon" aria-hidden="true">→</span>',
	);
	expect(audioFooter).toContain(
		'class="site-button site-button-large site-button-trailing"',
	);
	expect(css).toMatch(/\.site-button-large \{[^}]*min-height: 52px;/);
	expect(css).toContain(
		".site-button-large.site-button-trailing { padding-inline-end: min(var(--space-5), 6.25vw); }",
	);
});
