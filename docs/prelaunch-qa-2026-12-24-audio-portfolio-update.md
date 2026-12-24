# Audio portfolio update (Old News revised master + Lipstick & Eyelashes 28s study): release gate

Date: December 24, 2026
Repository: `kwilson21/thesuperhuman.us`
Branch: `update_audio_portfolio` (branched from `origin/main` at `b95ada12`)
Target: production `https://audio.thesuperhuman.us` and `https://thesuperhuman.us`
Rollback revision: `b95ada12` (previous `origin/main` commit; existing R2 keys remain untouched in `superhuman-audio`)

## Scope

- **Old News** (`old-news-recording`, `old-news-mastering`): switched the streaming audio pair in R2 to the owner's revised before/after V0 MP3 masters (`mix-b06e64a46b6b6720.mp3`, `master-e6ee4eefbd238de2.mp3`), set `alignment` to `0 / 0`, added explicit `laneLabels: ["Earlier master", "Revised master"]`, updated outcome-focused copy explaining active-section vs whole-song integrated loudness, and regenerated waveforms/loudness (`-9.77` vs `-9.44 LUFS` full-song integrated). The existing lyric video key is unchanged.
- **Lipstick & Eyelashes** (`lipstick-and-eyelashes-study`): added strictly as a portfolio-only unofficial practice study (no `src/content/releases/` entry, so excluded from `/releases`, `/music/*`, `/audio`, and `/audio/services`). Uses two freshly encoded 28-second faded MP3 excerpts (`1:00` to `1:28`, Chorus 2 into the solo vocal showcase, `1.5s` fade-in and fade-out, ID3 artist `Lydia Caesar`) uploaded to R2 (`unmixed-4783a07cc7e8e9f9.mp3`, `mix-730864509bbb6345.mp3`), with `matchLoudnessByDefault: true`, `laneLabels: ["Raw dry stems", "Re-mix & master"]`, visible badge, `Original artist: Lydia Caesar` bio link, disclaimer, and prominent `Listen to Official Release` CTA.
- **Schema & Player** (`src/lib/music-catalog.ts`, `src/components/audio/ComparisonPlayer.astro`, `src/pages/audio/portfolio.astro`, `src/styles/music-hubs.css`): added optional `https:`-validated `study` metadata, trimmed `laneLabels`, and `matchLoudnessByDefault` support without altering default behavior for existing examples or OG video copy checks.
- **Golden fixture update** (`tests/golden/fixtures/music-file.json.gz`): re-recorded via `UPDATE_GOLDEN=1` strictly for the two new Old News R2 keys and the resulting R2 seed digest (behavior unchanged).

## Non-distribution & R2 audit

- Zero `.wav` files exist anywhere in the repository, `public/`, `.private/`, or `dist/`.
- Zero audio files exist in `public/` or `dist/`.
- Both staged Lipstick & Eyelashes MP3s under gitignored `.private/music-assets/` measure exact `28.000000s` via `ffprobe`.
- Uploaded keys in R2 bucket `superhuman-audio`:
  - `music/old-news-recording/mix-b06e64a46b6b6720.mp3` (`5070254` bytes)
  - `music/old-news-recording/master-e6ee4eefbd238de2.mp3` (`5156832` bytes)
  - `music/lipstick-and-eyelashes-study/unmixed-4783a07cc7e8e9f9.mp3` (`859522` bytes)
  - `music/lipstick-and-eyelashes-study/mix-730864509bbb6345.mp3` (`897930` bytes)

## Hallmark audit triage

Read-only audit ran against `design.md`, `docs/design-standard.md`, changed components/styles, and local rendered screenshots (`1280x800`, `390x844`, `320x700`):

- **Defects fixed:**
  - `.study-badge` changed from `border-radius: 999px` / `0.75rem` to `border-radius: 3px` / `Inter 500 11px .12em` matching `design.md`.
  - `.study-actions .site-button` given `display: inline-flex; align-items: center; gap: .4rem;` to fix cramped arrow spacing, and external links updated to `↗` with screen-reader new-tab text.
  - `.case-credits h3` and `.case-credits p` raised from `0.85rem`/`0.82rem` to `0.875rem` (14px floor for `Libron` per `design.md`).
- **Design choices (unchanged):**
  - Cover artwork intentionally omitted for the unofficial study excerpt.
  - Mobile A/B switch keeps compact `A` / `B` buttons at `<=420px` (full labels remain directly above each lane).
- **False positives (per `docs/design-standard.md`):**
  - Missing Hallmark CSS stamp (skipped by design across this repo).
  - Pre-existing allowlisted `bare-ease` transition in `ComparisonPlayer.astro`.

## Independent reviews

- **Correctness & Security Reviewer:** zero blocking findings. Hardened `study.artistBioUrl` and `study.officialReleaseUrl` with explicit `https:` validation, trimmed `laneLabels`, clarified excerpt loudness note on `ComparisonPlayer.astro`, and expanded unit/render tests.
- **UI, Copy & Design Reviewer:** caught the `old-news-mastering` lane-label and whole-song vs active-loudness contradiction (fixed with `laneLabels: ["Earlier master", "Revised master"]` and explicit `comparisonNote` wording), sub-14px `.case-credits` text (fixed), and external `↗` indicator (fixed). Zero em-dashes, zero buzzwords, zero private DSP recipes, zero stale OG scene text lines.
- **Greptile v5 (PR #448, 4/5):** caught two P2 findings, both fixed: `.case-title .study-badge` specificity (so `.case-title p` no longer overrides `11px` / `--accent`) and honest SSR fallback meters in `ComparisonPlayer.astro` (render original export levels before JS/Web Audio activates `drawMeters()`).
- **Follow-up (non-blocking):** `scripts/og-video/scenes/audio-portfolio.html` still embeds the prior Old News waveform bars and can be re-rendered in a separate PR.

## Applicable Definition of Done

1. **Purpose and content:** PASS (verified locally; owner approved outcome-focused copy and attribution).
2. **Search and sharing:** PASS (`og-video-copy.test.ts` clean; no new public routes or releases added).
3. **Accessibility and responsive behavior:** PASS (verified locally via Playwright at `1280x800`, `390x844`, and `320x700` with zero horizontal overflow, clean heading hierarchy, `controlslist="nodownload"`, and new-tab screen-reader text).
4. **Performance and resilience:** PASS (`preload="none"`, byte-range `206` verified on all four local media endpoints).
5. **Forms and sensitive flows:** N/A (no forms or auth flows modified).
6. **Privacy, legal and measurement:** PASS (strict 28s faded non-downloadable excerpt, original artist credit + bio link + disclaimer + official release link, zero private DSP recipes or secrets).
7. **Release and final QA:**
   - **Implemented:** PASS
   - **Verified locally:** PASS (Playwright + visual inspection + full CI-equivalent suite on Node 26.13.1)
   - **Deployed:** PENDING (triggers on PR merge to `main`)
   - **Verified live:** PENDING (verify live HTML, `200`/`206` headers, and Playwright screenshots on `https://audio.thesuperhuman.us` after merge)
8. **Private owner center:** N/A (untouched).

## Follow-up: restore original vocal mix as Old News "Before"

- **Reason:** owner requested comparing the original vocal mix (`mix-e0df4fabd704edc5.mp3`, `7710331` bytes, already present in R2 `superhuman-audio`) against the revised final master (`master-e6ee4eefbd238de2.mp3`, `5156832` bytes), instead of comparing two masters.
- **Changes:**
  - `src/content/recordings/old-news-recording.json`: restored `versions.mix.key` to `music/old-news-recording/mix-e0df4fabd704edc5.mp3`.
  - `src/content/audio-examples/old-news-mastering.json`: removed `laneLabels` so default `Mix` / `Master` labels return, restored `alignment` to `0.05 / 0` (measured `+0.051s` lag across 10s to 115s with zero drift), updated `comparisonNote` for `-12.2 vs -9.4 LUFS` whole-song integrated loudness, and regenerated waveforms/loudness (`-12.23` vs `-9.44 LUFS`).
  - `tests/golden/music-file.test.ts` and `tests/golden/fixtures/music-file.json.gz`: updated `KEYS.mix` and re-recorded strictly for the restored `mix` R2 key and digests (`pnpm run golden:diff music-file` verified zero other field changes).
- **Lipstick & Eyelashes:** untouched.
