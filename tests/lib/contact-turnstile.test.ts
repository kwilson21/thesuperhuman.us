import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { expectSource } from "../helpers/source-text";

const contact = readFileSync(
	new URL("../../src/components/ContactForm.astro", import.meta.url),
	"utf8",
);

const script = readFileSync(
	new URL("../../src/scripts/contact-page.ts", import.meta.url),
	"utf8",
);

const page = readFileSync(
	new URL("../../src/pages/contact.astro", import.meta.url),
	"utf8",
);

it("loads the Contact Turnstile SDK explicitly via contact-page.ts on /contact", () => {
	expect(contact).not.toContain(
		'src="https://challenges.cloudflare.com/turnstile/v0/api.js"',
	);
	expect(page).not.toContain("challenges.cloudflare.com");
	expect(contact).toContain("data-contact-turnstile");
	expect(script).toContain(
		"https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
	);
});

it("clears the retry warning when the Turnstile widget renders", () => {
	expectSource(script).toContain(
		'const error = form!.querySelector<HTMLElement>( \'[data-form-error="turnstileToken"]\', ); if (error) { error.textContent = ""; error.hidden = true; }',
	);
});
