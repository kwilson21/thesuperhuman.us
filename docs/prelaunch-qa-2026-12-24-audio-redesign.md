# Audio studio vs artist split (1B) + Listening Room portfolio (2A) + 60s Lipstick study: release gate

Date: December 24, 2026
Repository: `kwilson21/thesuperhuman.us`
Branch: `feat/audio-studio-redesign-and-music-subdomain` (branched from `origin/main` at `52822661`)
Targets: `https://audio.thesuperhuman.us` (studio), `https://music.thesuperhuman.us` (artist, requires Cloudflare Custom Domain + Turnstile hostname binding), `https://thesuperhuman.us` (main software site)

## Owner decisions implemented

- **1B Subdomain Separation:** `audio.thesuperhuman.us` hosts only the mixing and mastering studio (`Kazon Wilson · Studio`, nav `Portfolio · Services`, CTA `Start your song`), while `music.thesuperhuman.us` hosts artist releases (`Kazon`, nav `Releases`, quiet footer, no booking CTA). Cross-host 301 redirects in `src/lib/host-routing.ts` keep the two isolated on production hosts while leaving `/api/*`, `/audio/file/*`, `/music/file/*`, localhost, and `*.workers.dev` untouched.
- **2A Portfolio Redesign (The Listening Room):** replaced per-track `The process` icon strips, 3-column credit walls, empty filter tabs, and duplicate service grids with a compact left track rail paired with a single hero dual-lane A/B deck. On mobile (`<= 860px`) the rail collapses cleanly into a horizontally scrollable tab strip above the full-width deck.
- **Window A (1:22 to 2:22) 60-second *Lipstick & Eyelashes* study excerpt:** freshly encoded from 24-bit WAV sources (`1.5s` `qsin` fade-in and fade-out, 48 kHz stereo V0 MP3, ID3 artist `Lydia Caesar`, verified `60.000000s` exact and `+0 ms` cross-correlation lag) and uploaded to Cloudflare R2 `superhuman-audio`:
  - `music/lipstick-and-eyelashes-study/unmixed-7ead1d39949d43a4.mp3` (`1,847,496` bytes)
  - `music/lipstick-and-eyelashes-study/mix-fe10e051507f20f0.mp3` (`1,922,712` bytes)
- **Match loudness OFF by default:** removed `matchLoudnessByDefault: true` from `lipstick-and-eyelashes-study.json` so every track plays at its export level by default (`-12.2 vs -9.4 LUFS` on Old News, `-16.2 vs -10.6 LUFS` across the 60s Lipstick excerpt). Manual toggle stays available.
- **Old News credits:** updated `old-news-recording.json` and `old-news-mastering.json` to credit Kazon for vocals, recording (with help from his daughter), mixing, and mastering, and Lexi Banks for beat production and instrumental mixing.

## Hallmark audit triage

Read-only audit ran against `design.md`, `docs/design-standard.md`, changed routes/components/styles, and local rendered screenshots (`1280x800`, `390x844`, `320x700`):

- **Defects fixed:**
  - `Listen to Official Release ↗` wrapped onto a second line inside `.room-study-bar` at desktop width; moved beside `<h2>Lipstick & Eyelashes</h2>` inside `.room-panel-head` so both rows align cleanly.
  - `.room-summary` used full `--ink` weight directly under the player, competing with the A/B deck; softened to `--muted` so playback remains the focal point.
  - Studio Home had a redundant `Open full Listening Room →` link directly below the section heading's `Open full portfolio →`; removed the duplicate link.
- **Design choices (aligned with owner decisions):**
  - `60s` typographic tile used in the rail for the unofficial study excerpt instead of cover artwork.
  - Mobile A/B switch keeps compact `A` / `B` buttons at `<= 500px`; full lane labels stay directly above each waveform.
- **False positives (per `docs/design-standard.md`):**
  - Missing Hallmark CSS stamp (skipped repo-wide by design).

## Applicable Definition of Done

1. **Purpose and content:** PASS (owner-approved `1B + 2A + Window A`, Match loudness OFF by default, accurate Old News recording credit, outcome-focused copy, zero em-dashes or private DSP parameters).
2. **Search and sharing:** PASS (`og-video-copy.test.ts`, `og-tags.test.ts`, `canonical.test.ts`, and `host-routing.test.ts` all pass; `music.thesuperhuman.us/` maps to `audio-releases` OG scene).
3. **Accessibility and responsive behavior:** PASS (ARIA `tablist`/`tab`/`tabpanel` with arrow/Home/End keyboard navigation, `aria-selected`, outgoing audio pause on switch, `controlslist="nodownload"`, zero horizontal overflow at `1280x800`, `390x844`, and `320x700`).
4. **Performance and resilience:** PASS (`preload="none"`, byte-range `206` verified on all four audio endpoints, non-JS fallback shows all panels stacked cleanly).
5. **Forms and sensitive flows:** N/A (no forms or auth handlers modified; `/offer/*` redirects to main site from both `audio.` and `music.` hosts).
6. **Privacy, legal and measurement:** PASS (strict 60s faded non-downloadable excerpt, original artist credit + bio link + disclaimer + official release link, updated privacy notice covering `music.thesuperhuman.us`, zero `.wav` or bundled audio files in repo/public/dist).
7. **Release and final QA:**
   - **Implemented:** PASS
   - **Verified locally:** PASS (Playwright visual QA + full CI-equivalent gates on Node 26.13.1)
   - **Deployed:** PENDING (triggers on PR merge to `main`)
   - **Verified live (`audio.thesuperhuman.us`):** PENDING
   - **Operator prerequisite (`music.thesuperhuman.us`):** bind Custom Domain `music.thesuperhuman.us` to Worker `thesuperhuman-us` and add `music.thesuperhuman.us` to Cloudflare Turnstile hostnames.
8. **Private owner center:** N/A (untouched).
