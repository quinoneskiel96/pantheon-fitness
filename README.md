# Pantheon Fitness

Coach + client portal for Pantheon Fitness. The coach ("Professor") manages clients; each client signs in to their own view.

## Features
- **Coach view:** client roster, in-depth client profiles (with private coach notes), goals, programs (draft / active / archived),
  nutrition targets, a weekly check-in queue (weight trend, progress photos, replies, unreviewed badge), form-check video review with timestamped comments, a storage readout, journal comments, messaging, client login management.
- **Client view:** dashboard, goals & progress charts (weight / body fat), active program, food + water logging against targets,
  weekly check-ins with progress photos, a weight trend and then-vs-now photo compare, form-check video uploads, a daily fitness journal, and messaging with Professor.
- **Join page (`/#/join`):** public new-member application (name, email, password, age, height, weight, goal, experience, days/week).
  Applicants are *pending* and only see a "Professor will review your application" screen until the coach approves them under **New members**.
  Protected by validation, a unique email, a honeypot field, a per-IP rate limit (`SIGNUP_RATE_LIMIT`, default 5/hour) and scrypt-hashed passwords.
- **Daily habits:** the coach assigns habits (optional target + unit); clients tick them off on their Today screen with streaks and 7/30-day completion %.
  The coach sees adherence on the client's Profile and Habits tabs and a 7-day summary on the client list.
- **Workout logger (Hevy/Strong style):** start today's program session or an empty workout, log weight × reps (or time/distance for cardio) set by set,
  see last time's numbers inline, auto rest timer, exercise library picker with custom exercises, summary with volume, duration and PRs (Epley e1RM),
  per-exercise history charts and a PR list. In-progress workouts are kept in the browser (localStorage) so a refresh doesn't lose them. Coaches see clients' workouts and PRs.
- Role-based access: a coach only sees their own clients; a client only sees their own data. Drafts (programs, nutrition targets) stay hidden from clients until activated.

## Olympian look and the Hall of Olympus

- **Brand palette:** charcoal `#252527` base with a subtle self-hosted marble texture (`public/img/marble.webp`, 2.5 KB), gold `#B68D4D` (gold-leaf gradients and a sheen on primary buttons and headings), and off-white `#F1EBE0` text. Text and UI colors meet WCAG AA contrast on the charcoal panels.
- **Type:** Montserrat for body and UI text, Cinzel for display headings. Both are self-hosted in `public/fonts`.
- **Greek details, all SVG:** a meander (Greek key) border under page headers and along card tops, laurel wreaths around habit streaks and PR badges, and colonnade dividers on the coach dashboard.
- **Logo mark:** a geometric gold-and-cream Doric column after the brand mark (`public/logo.svg`). It is also used for the favicon, the app icons (`public/img/icon*.png`, with a laurel accent), the web manifest for Add to Home Screen, and the loading spinner (the column with a rotating laurel).
- **Rewards:** the server computes them in `rewards.js`. Each comes in bronze, silver and gold tiers:

  | Honor | Earned by | Bronze / silver / gold |
  |---|---|---|
  | Hermes | Longest streak on a step habit | 7 / 30 / 100 days |
  | Poseidon | Longest streak on a water habit | 7 / 30 / 100 days |
  | Athena | Longest daily journal streak | 7 / 30 / 100 days |
  | Apollo | 30-day habit completion (needs 14+ days of habits) | 60 / 80 / 95 % |
  | Atlas | Best deadlift e1RM (excludes Romanian and stiff-leg) | 225 / 315 / 405 lb |
  | Hercules | Total workouts logged | 10 / 50 / 150 |
  | Nike | Personal records broken | 5 / 25 / 75 |

  - Earned tiers are stored in the additive `trophy_awards` table, and an honor is kept once won.
  - Clients see the Hall of Olympus (Olympus tab). A laurel celebration plays when a new tier is earned after a habit tick, a finished workout, a journal save or a check-in.
  - Coaches see the same Hall on the client's Profile tab.
  - The API is `GET /api/clients/:id/trophies` and `POST /api/clients/:id/trophies/seen` (client only). Both follow the usual access rules.
- **Motion:** every animation is switched off under `prefers-reduced-motion: reduce`.

### Credits and licenses

- **Hero image:** "Belvedere Apollo Pio-Clementino Inv1015.jpg" by Marie-Lan Nguyen (2009), Wikimedia Commons, **public domain**.
  - Source: https://commons.wikimedia.org/wiki/File:Belvedere_Apollo_Pio-Clementino_Inv1015.jpg
  - The image was cropped above the hips, gold-toned on charcoal with a vignette and glow, and saved as WebP (`public/img/hero-apollo.webp`, `hero-apollo-560.webp`).
- **Fonts:** both are from the @fontsource 5.3 packages, under the SIL Open Font License 1.1. The license texts are in `public/fonts/`.
  - Cinzel by Natanael Gama
  - Montserrat by Julieta Ulanovsky and The Montserrat Project Authors
- **Marble texture, meander, laurels, medals and logo:** original SVG/procedural artwork made for this project.

## Stack
Node 24 + Express, built-in `node:sqlite`, vanilla JS single-page app, Chart.js (vendored in `public/vendor/`). Passwords are hashed with scrypt; session tokens are stored in the database.

## Run locally
```bash
npm install
npm start            # http://localhost:3000
```
An empty database seeds itself on first start: the coach and Amari (comped test client, draft "Fat-Loss Phase 1" program and draft nutrition targets).
In development the login page shows a coach quick-login button; it is hidden when `NODE_ENV=production`.

Schema changes are applied automatically on start (new tables / columns only), so existing databases keep their data.

`npm run seed` **wipes all data** and re-seeds. Never run it against real data.

## Environment variables
| Variable | Purpose |
|---|---|
| `PORT` | Port to listen on (default 3000) |
| `NODE_ENV` | `production` hides the dev quick-login and requires the seed password from env |
| `DB_PATH` | SQLite file (default `./data/pantheon.db`) |
| `UPLOAD_DIR` | Photo and form-check video folder (default: `uploads` next to the SQLite file, so `/var/data/uploads` when `DB_PATH` is `/var/data/pantheon.db`) |
| `SEED_COACH_PASSWORD` | Coach password used when seeding an empty DB |
| `SIGNUP_RATE_LIMIT` | Max sign-ups per IP per hour (default 5) |
| `SEED_AMARI_PASSWORD` | Optional. Otherwise the coach creates Amari's login from his Profile tab |

Clients can sign in with their email or, if one is set, a username (matched case-insensitively).

Seeded logins: `kiel@pantheonfitness.net` (in development the password is `Apollo2020`, or `SEED_COACH_PASSWORD` if that is set) and Amari at `amari@pantheon.example` or username `THEGOAT` (no password until the coach sets one).

## Deploy (Render)
`render.yaml` describes a Node web service (health check `/api/health`). Live production uses a paid instance with a 1 GB persistent disk at `/var/data` (`DB_PATH=/var/data/pantheon.db`). Uploads go in the same directory (`/var/data/uploads`) so they survive deploys. Photos are capped at 5 MB each (3 per check-in) and form-check videos at 60 seconds / 50 MB. The coach dashboard shows disk use and can delete old videos. Do not raise the disk size without Professor's approval.

## Form Forge (beta, coach only)

Hephaestus's on-device form tracker (MediaPipe Pose in the browser; goblet squat, split squat, glute bridge, plus barbell back squat, conventional deadlift and bench press as of v0.2.0). Source of truth for the tool: `form-tracker/` (the app's copy of his prototype with two small additions in `js/app.js`: the `?vendor=1` self-host switch and the host-app `loadClip` message, and one wording change: the deadlift proxy cue reads "Possible back position change, review video"). His test clips and tests are **not** in this repo.

- **Flag, OFF by default.** On when `FORM_TRACKER_BETA=1` (env var on the server) **or** the coach ticks "Form Forge" under *Beta features* on the Clients page (stored in the `meta` table). Clients never see it either way: `/me` omits `features` for them, every Form Forge API route answers 404 to anyone but the coach, and the tool's files are not in `public/`.
- **Files are gated.** `/form-tracker/*` is served only to a signed-in coach with the flag on, via a short-lived `HttpOnly` cookie (`pf_ft`, path `/form-tracker`) that the app sets with `POST /api/form-tracker/session`. Only `index.html`, `css/*.css`, `js/*.js` and `vendor/*` are served.
- **Where it shows.** Coach menu *Form Forge (beta)* (live camera or uploaded clip), and on every form-check clip *Analyze this clip* / *Import summary JSON*.
- **Drafts, never auto-sent.** A clip's `pantheon.formcheck.v1` summary is validated server-side (untrusted input), stored in `form_check_analyses`, and turned into rows in `form_check_drafts` using Hephaestus's `review.js`. Clients cannot see analyses or drafts. A draft becomes a normal timestamped comment (visible to the client) only when the coach taps **Accept**, optionally after editing it. Live-camera summaries have no clip timestamps, so they cannot be attached.
- **Privacy.** Frames are analyzed in the coach's browser; only the ~5-20 KB JSON summary reaches the server. By default MediaPipe is fetched from jsDelivr / Google Storage (pinned in `form-tracker/js/config.js`). `npm run form-tracker:vendor` downloads those files into `form-tracker/vendor/` (git-ignored) and the app then self-hosts them automatically.
- **Thresholds.** Every threshold is in `form-tracker/js/config.js`.
- **Big-3 (v0.2.0).** Same `pantheon.formcheck.v1` schema (adds `schemaMinor: 1`, new exercise ids, fault types and metric keys; v0.1.0 summaries still import). Library exercises map to the tool only by exact id: `barbell-back-squat`, `barbell-deadlift` (conventional), `barbell-bench-press`; Romanian/sumo/trap-bar deadlifts, front/pause squats and incline/paused bench are not mapped. The deadlift back check is only a proxy (hip-shoulder-ear angle drift in a 2D pose estimate): coaches see it as "Possible back position change, review video", and its draft comment is a neutral cue ("Brace and stay tall through the pull") so a client is never told their back is rounding. Bench elbow flare and uneven lockout are not measured and summaries that claim them are rejected.

