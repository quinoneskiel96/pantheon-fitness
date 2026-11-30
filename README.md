# Pantheon Fitness

Coach + client portal for Pantheon Fitness. The coach ("Professor") manages clients; each client signs in to their own view.

## Features
- **Coach view:** client roster, in-depth client profiles (with private coach notes), goals, programs (draft / active / archived),
  nutrition targets, check-in review with progress photos and feedback, journal comments, messaging, client login management.
- **Client view:** dashboard, goals & progress charts (weight / body fat), active program, food + water logging against targets,
  weekly check-ins with progress photos, a daily fitness journal, and messaging with Professor.
- Role-based access: a coach only sees their own clients; a client only sees their own data. Drafts (programs, nutrition targets) stay hidden from clients until activated.

## Stack
Node 24 + Express, built-in `node:sqlite`, vanilla JS single-page app, Chart.js (vendored in `public/vendor/`). Passwords are hashed with scrypt; session tokens are stored in the database.

## Run locally
```bash
npm install
npm start            # http://localhost:3000
```
An empty database seeds itself on first start: the coach, Amari (first real client, draft "Fat-Loss Phase 1" program and draft nutrition targets),
and three EXAMPLE clients (Maya, Marcus, Priya). In development the login page shows example-login buttons; they are hidden when `NODE_ENV=production`.

`npm run seed` **wipes all data** and re-seeds. Never run it against real data.

## Environment variables
| Variable | Purpose |
|---|---|
| `PORT` | Port to listen on (default 3000) |
| `NODE_ENV` | `production` hides example logins and requires seed passwords from env |
| `DB_PATH` | SQLite file (default `./data/pantheon.db`) |
| `UPLOAD_DIR` | Progress-photo folder (default `./uploads`) |
| `SEED_COACH_PASSWORD`, `SEED_MAYA_PASSWORD`, `SEED_MARCUS_PASSWORD`, `SEED_PRIYA_PASSWORD` | Passwords used when seeding an empty DB |
| `SEED_AMARI_PASSWORD` | Optional. Otherwise the coach creates Amari's login from his Profile tab |

Seeded logins: `coach@pantheon.example`, `maya@pantheon.example`, `marcus@pantheon.example`, `priya@pantheon.example`, `amari@pantheon.example` (no password until set).

## Deploy (Render)
`render.yaml` describes a free Node web service (health check `/api/health`). On the free plan the disk is ephemeral: data and photos reset when the service restarts or redeploys.
For real client data, use a paid instance with a persistent disk and point `DB_PATH` / `UPLOAD_DIR` at it.
