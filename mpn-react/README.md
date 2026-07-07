# MPN Phenotyping — web app (React)

A high-end, **fully client-side** web app that turns de-identified clinical notes and
pathology reports into a **sourced WHO 2016/2022 diagnosis** and matched **prognostic
risk scores** for myeloproliferative neoplasms (polycythemia vera, essential
thrombocythemia, myelofibrosis). Bring your own **OpenAI / Anthropic / Google** API key —
all model calls go browser-direct; there is no backend and nothing is stored.

It re-implements the diagnosis + prognosis logic of the
[mpn-phenotyping-pipeline](https://github.com/muhammadali-k/mpn-phenotyping-pipeline)
(WHO 2016/2022 criteria; Conventional PV risk, revised IPSET, DIPSS, DIPSS+, MIPSS70,
MIPSS70+ v2.0) as a marketing landing that leads into the interactive tool.

Design system: **"Lancet · The Evidence Grid"** — hairline borders as structure,
editorial serif display (Newsreader), tabular mono numerals (IBM Plex Mono), a single
teal accent quarantined to actionable affordances, and provenance rendered as the visible
"wiring" of the interface (numbered source chips → source rail).

> **Not a medical device.** Research and decision-support only. Every output must be
> confirmed by a qualified hematologist. Use **de-identified** or synthetic text only —
> general-purpose models are not covered by a HIPAA BAA.

## Stack

- **Vite + React 19 + TypeScript** (static SPA, no server)
- **Tailwind CSS v4** (CSS-first `@theme`, light + engineered dark scale)
- **Framer Motion** (restrained entrances), **lucide-react** (icons), **Radix UI** (accessible dialog)
- All clinical logic in `src/lib/engine.ts`; de-identification in `src/lib/deid.ts`

## Develop

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # typecheck + production build → dist/
npm run preview  # serve the production build locally
```

## Project layout

```
src/
  lib/
    engine.ts         # schema, WHO diagnosis, prognosis, LLM clients (OpenAI/Anthropic/Gemini)
    deid.ts           # in-browser PHI scrubber / redaction preview
    store.tsx         # app state (theme, provider config, session keys, role)
    theme.ts, util.ts
  components/
    ui/               # design-system primitives (Card, SourceChip, Button, Modal, Reveal, …)
    landing/          # Nav + landing sections (Hero, StatBand, HowItWorks, RiskShowcase, Privacy, …)
    tool/             # the interactive 3-step tool (Tool, fields, DeidPanel, Results, ProviderKeyModal)
  App.tsx
```

## Deploy a shareable link (GitHub Pages, automatic)

This repo ships a GitHub Actions workflow (`.github/workflows/deploy.yml`) that **builds
and publishes to GitHub Pages on every push** — you never run a build yourself.

1. Put this `mpn-react/` folder into your repository (the workflow expects it at
   `mpn-react/`; if you place the app at the repo root, delete the two
   `working-directory: mpn-react` lines and set the artifact `path:` to `dist`).
2. Push to `main` (or `master`).
3. On GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. The workflow runs and your shareable link appears at
   `https://<user>.github.io/<repo>/` within a minute or two.

The Vite `base` is set to `./` (relative), so the built site works under any Pages
subpath without reconfiguration. A `.nojekyll` file is emitted into `dist/` so every
asset is served unmodified.

### Deploy elsewhere

Any static host works identically — Netlify / Cloudflare Pages (build command
`npm run build`, output `dist`), an institutional web server, or a bucket. Because all
model calls are browser-direct, there are no server-side secrets.

## Privacy model

- **No backend.** The app is static files; extraction calls go from the user's device
  straight to the chosen provider, authenticated with the user's own key.
- **Client-side de-identification.** A PHI scrubber flags likely identifiers and can redact
  them before anything is sent; a required attestation gates every call.
- **Keys stay local.** API keys live in tab memory, or `sessionStorage` (cleared on tab
  close) if the user opts in. Nothing is proxied, logged, or persisted.

## License

MIT (inherits from the parent pipeline project). Investigational research tool; not a
medical device.
