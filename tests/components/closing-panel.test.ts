import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) =>
	readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

const footer = read("src/components/Footer.astro");
const audioFooter = read("src/components/audio/AudioFooter.astro");
const global = read("src/styles/global.css");

it("keeps the footer landmark, class names and nav label", () => {
	expect(footer).toContain('<footer class="compact-footer site-shell">');
	expect(footer).toContain('<nav aria-label="Elsewhere">');
	expect(footer).toContain(".footer-name { font-size: 1.5rem;");
});

it("defaults to the invitation with one Get in touch button to /contact", () => {
	expect(footer).toContain('variant = "invitation"');
	expect(footer).toContain('buttonLabel = "Get in touch"');
	expect(footer).toContain('buttonPath = "/contact"');
	expect(footer).not.toMatch(/compact\?: boolean/);
});

it("has no heading, line, or sticky mobile overlay in the footer", () => {
	expect(footer).not.toContain("heading");
	expect(footer).not.toContain("closing-line");
	expect(footer).not.toContain("closing-heading");
	expect(footer).not.toContain("pinned-contact");
	expect(footer).not.toContain("setupPinnedContact");
});

it("shows the name mark only in the quiet panel", () => {
	expect(footer).toContain("{variant === 'quiet' && <a class=\"footer-name\"");
});

it("shows the panel button only in the invitation, before the nav", () => {
	expect(footer).toContain(
		"{variant === 'invitation' && <a class=\"site-button site-button-large site-button-trailing\" href={mainHref(buttonPath)} data-closing-button>",
	);
	expect(footer.indexOf("data-closing-button")).toBeLessThan(
		footer.indexOf('<nav aria-label="Elsewhere">'),
	);
});

it("puts the legal line after the nav", () => {
	expect(footer.indexOf('<p class="closing-legal">')).toBeGreaterThan(
		footer.indexOf('<nav aria-label="Elsewhere">'),
	);
	expect(footer).toMatch(/\.closing-legal \{[^}]*text-wrap: balance;[^}]*\}/);
	expect(footer).toContain(
		'<p class="closing-legal">The Superhuman Group LLC · {year}</p>',
	);
});

it("keeps the four main footer links (GitHub, LinkedIn, Resume, Privacy) and drops Work with me", () => {
	expect(footer).toContain('<a href="https://github.com/kwilson21">GitHub</a>');
	expect(footer).toContain(
		'<a href="https://www.linkedin.com/in/kazonwilson/">LinkedIn</a>',
	);
	expect(footer).toContain("<a href={resumeHref}>Resume</a>");
	expect(footer).toContain("<a href={privacyHref}>Privacy</a>");
	expect(footer).not.toContain("Work with me");
});

it("draws the panel from tokens with no border, shadow or motion", () => {
	expect(footer).toMatch(
		/\.closing-panel \{[^}]*background: var\(--panel\);[^}]*border-radius: var\(--radius-panel\);/,
	);
	expect(footer).toMatch(/\.closing-panel \{[^}]*padding: 3rem 2rem 2\.25rem;/);
	expect(footer).not.toMatch(
		/border-top|box-shadow|data-reveal|animation|#[0-9a-fA-F]{3,6}\b/,
	);
	expect(global).toMatch(
		/\.site-button \{[^}]*border-radius: var\(--radius-button\);/,
	);
});

const quiet = ["src/pages/contact.astro"];

const invitation = [
	"src/pages/index.astro",
	"src/pages/work.astro",
	"src/pages/projects.astro",
	"src/pages/projects/tally.astro",
	"src/pages/projects/kaillera-next.astro",
	"src/pages/about.astro",
	"src/pages/writing/ai-gives-you-speed.astro",
	"src/pages/privacy.astro",
	"src/pages/404.astro",
];

const studioPages = [
	"src/pages/audio/index.astro",
	"src/pages/audio/portfolio.astro",
	"src/pages/audio/services.astro",
];

const artistPages = [
	"src/pages/audio/releases.astro",
	"src/pages/music/[slug].astro",
];

it("gives quiet pages the quiet panel", () => {
	for (const path of quiet)
		expect(read(path), path).toMatch(
			/<Footer variant="quiet"( slot="footer")? \/>/,
		);
});

it("gives invitation pages the default invitation panel", () => {
	for (const path of invitation)
		expect(read(path), path).toMatch(/<Footer[^>]*slot="footer" \/>/);
});

it("gives Studio pages the Start your song AudioFooter, start quiet, and Artist pages quiet artist mode", () => {
	expect(audioFooter).toContain(
		'const { variant = "invitation", mode = "studio" } = Astro.props;',
	);
	expect(audioFooter).toContain("Start your song");
	expect(audioFooter).toContain("mainHref('/')");
	expect(audioFooter).not.toContain("<Footer ");

	for (const path of studioPages)
		expect(read(path), path).toContain('<AudioFooter slot="footer" />');
	expect(read("src/pages/audio/start.astro")).toContain(
		'<AudioFooter variant="quiet" slot="footer" />',
	);

	for (const path of artistPages)
		expect(read(path), path).toContain(
			'<AudioFooter mode="artist" variant="quiet" slot="footer" />',
		);
});

it("keeps Home free of inline ContactForm and sends SiteNav CTA to /contact", () => {
	const home = read("src/pages/index.astro");
	expect(home).not.toContain("ContactForm");
	const nav = read("src/components/SiteNav.astro");
	expect(nav).toContain('mainHref("/contact")');
	expect(nav).toContain('label: "Get in touch"');
});

it("does not stack bottom padding above the panel on Privacy or essay close", () => {
	const privacy = read("src/pages/privacy.astro");
	expect(privacy).toContain('<article class="site-shell pt-16">');
	expect(privacy).not.toContain("py-16");
	expect(read("src/pages/writing/ai-gives-you-speed.astro")).toContain(
		".essay-close { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 1.5rem; padding-block: 2rem 0;",
	);
});

it("keeps the link and large button arrows still under reduced motion", () => {
	expect(global).toContain(
		".site-link span, .site-link:hover span { transition: none; transform: none; }",
	);
	expect(global).toContain(
		".site-button-large span, .site-button-large:hover span { transition: none; transform: none; }",
	);
});

it("uses ink for readable footer link hover text on the panel", () => {
	expect(footer).toMatch(
		/\.compact-footer nav a:hover \{ color: var\(--ink\); \}/,
	);
	expect(footer).not.toMatch(/nav a:hover \{ color: var\(--accent\)/);
});
