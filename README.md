# Pantheon Fitness

Coach + client portal for Pantheon Fitness. The coach ("Professor") manages clients; each client signs in to their own view.

## Features
- **Coach view:** client roster, in-depth client profiles (with private coach notes), goals, programs (draft / active / archived),
  nutrition targets, check-in review with progress photos and feedback, journal comments, messaging, client login management.
- **Client view:** dashboard, goals & progress charts (weight / body fat), active program, food + water logging against targets,
  weekly check-ins with progress photos, a daily fitness journal, and messaging with Professor.
- **Join page (`/#/join`):** public new-member application (name, email, password, age, height, weight, goal, experience, days/week).
  Applicants are *pending* and only see a "Professor will review your application" screen until the coach approves them under **New members**.
  Protected by validation, a unique email, a honeypot field, a per-IP rate limit (`SIGNUP_RATE_LIMIT`, default 5/hour) and scrypt-hashed passwords.
- **Daily habits:** the coach assigns habits (optional target + unit); clients tick them off on their Today screen with streaks and 7/30-day completion %.
  The coach sees adherence on the client's Profile and Habits tabs and a 7-day summary on the client list.
- **Workout logger (Hevy/Strong style):** start today's program session or an empty workout, log weight × reps (or time/distance for cardio) set by set,
  see last time's numbers inline, auto rest timer, exercise library picker with custom exercises, summary with volume, duration and PRs (Epley e1RM),
  per-exercise history charts and a PR list. In-progress workouts are kept in the browser (localStorage) so a refresh doesn't lose them. Coaches see clients' workouts and PRs.
- Role-based access: a coach only sees their own clients; a client only sees their own data. Drafts (programs, nutrition targets) stay hidden from clients until activated.

## Stack
Node 24 + Express, built-in `node:sqlite`, vanilla JS single-page app, Chart.js (vendored in `public/vendor/`). Passwords are hashed with scrypt; session tokens are stored in the database.

## Run locally
```bash
npm install
npm start            # http://localhost:3000
```
An empty database seeds itself on first start: the coach and Amari (first real client, draft "Fat-Loss Phase 1" program and draft nutrition targets).
In development the login page shows a coach quick-login button; it is hidden when `NODE_ENV=production`.

Schema changes are applied automatically on start (new tables / columns only), so existing databases keep their data.

`npm run seed` **wipes all data** and re-seeds. Never run it against real data.

## Environment variables
| Variable | Purpose |
|---|---|
| `PORT` | Port to listen on (default 3000) |
| `NODE_ENV` | `production` hides the dev quick-login and requires the seed password from env |
| `DB_PATH` | SQLite file (default `./data/pantheon.db`) |
| `UPLOAD_DIR` | Progress-photo folder (default `./uploads`) |
| `SEED_COACH_PASSWORD` | Coach password used when seeding an empty DB |
| `SIGNUP_RATE_LIMIT` | Max sign-ups per IP per hour (default 5) |
| `SEED_AMARI_PASSWORD` | Optional. Otherwise the coach creates Amari's login from his Profile tab |

Seeded logins: `coach@pantheon.example` and `amari@pantheon.example` (no password until the coach sets one).

## Deploy (Render)
`render.yaml` describes a free Node web service (health check `/api/health`). On the free plan the disk is ephemeral: data and photos reset when the service restarts or redeploys.
For real client data, use a paid instance with a persistent disk and point `DB_PATH` / `UPLOAD_DIR` at it.
