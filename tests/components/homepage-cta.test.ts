import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) =>
	readFileSync(new URL(path, import.meta.url), "utf8");

it("routes Home CTAs to Contact and direct /resume.pdf, and simplifies nav/footer links", () => {
	const home = read("../../src/pages/index.astro");
	const siteNav = read("../../src/components/SiteNav.astro");
	const footer = read("../../src/components/Footer.astro");

	expect(home).toContain(
		'<a class="site-button" href="/contact">Get in touch</a>',
	);
	expect(home).toContain(
		'<a class="site-link" href="/resume.pdf">Resume (PDF)',
	);
	expect(home).not.toContain("<WorkWithMe");
	expect(home).not.toContain("/software/start");
	expect(siteNav).toContain('mainHref("/projects")');
	expect(siteNav).toContain('label: "Projects"');
	expect(siteNav).toContain('mainHref("/contact")');
	expect(footer).toContain("<a href={resumeHref}>Resume</a>");
	expect(footer).not.toContain("Work with me");
	expect(footer).not.toContain("ko-fi.com");
});
