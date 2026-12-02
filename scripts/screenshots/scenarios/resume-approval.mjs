// A fictional seeded request gets a protected owner confirmation page; an unseeded request id
// gets the expired-request answer immediately on GET.
const confirmId = "00000000-0000-4000-8000-000000000001";
const expiredId = "00000000-0000-4000-8000-000000000000";
const at = "2026-11-12T12:00:00.000Z";

export default {
	title: "Resume approval",
	async run({ capture, kvPut }) {
		kvPut(
			"RESUME_STORE",
			`req:${confirmId}`,
			JSON.stringify({
				name: "Sample Requester",
				email: "requester@example.test",
				company: "Sample Studio",
				audience: "general",
				note: "Synthetic screenshot fixture.",
				ts: Date.parse(at),
			}),
		);

		const steps = [];

		for (const [title, name, expired] of [
			["Confirm resume delivery", "confirm", false],
			["Expired approval page", "expired", true],
		]) {
			const images = [];

			for (const viewport of ["desktop", "phone"]) {
				const file = await capture({
					file: `resume-approval-${name}-${viewport}.png`,
					path: `/owner/resume-approve?id=${expired ? expiredId : confirmId}`,
					viewport,
					owner: true,
					status: expired ? 404 : 200,
					prepare: async (page) => {
						if (expired) {
							await page
								.getByRole("heading", {
									name: "Already processed or expired",
								})
								.waitFor();

							return;
						}

						await page
							.getByRole("button", { name: "Approve and send resume" })
							.waitFor();
					},
				});

				images.push({ file, caption: `${title} (${viewport})` });
			}

			steps.push({ title, images });
		}

		return steps;
	},
};
