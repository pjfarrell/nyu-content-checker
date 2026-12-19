# NYU Content Checker

Staff add public NYU web pages. The app fetches them, keeps every version in MySQL and a local data
lake, finds content that is outdated, contradictory, or duplicated across pages and sites, and routes
each flag to the owning office for a person to confirm or dismiss.

## Run with Docker

Requires [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or any Docker with Compose).

1. Copy `.env.example` to `.env`. Set `DB_PASSWORD` (letters and digits) and a contact address in
   `USER_AGENT`. Never commit `.env`.

2. Build and start MySQL and the app:

   ```bash
   docker compose up --build
   ```

3. Open http://localhost:3001.

The first start loads the database schema and starting pages, copies the saved copies of the 8 pages
whose sites block automated fetching (Wagner, CAS, Silver), and runs the pipeline once. That run takes
about a minute (the embedding model, about 90 MB, downloads once) and ends with all 15 pages, about
190 sections, and a few flags in the Review queue. After that the pipeline runs daily and the
classifier retrains automatically.

Stop with Ctrl+C, or `docker compose down`. Data is kept in Docker volumes between starts; to start
over with an empty database, run `docker compose down -v`.

Optional `.env` settings (defaults in brackets): `APP_PORT` [3001], `REVIEWER` [staff],
`SCHEDULER` [on], `PIPELINE_INTERVAL_HOURS` [24], `RETRAIN_AFTER_REVIEWS` [5], `PRISMA_LOG` [off].

## Test it

```bash
docker compose exec app npm test
```

In the browser:

1. **Dashboard → Run now.** The run log lists each page as `new version`, `unchanged`, or `NO CONTENT`.
2. **Pages → Add page.** Paste a new `https://….nyu.edu/…` URL; it appears with its office. Adding the
   same URL again is refused.
3. **Blocked page.** Add a `https://wagner.nyu.edu/…` page. It shows **Needs saved copy** with steps:
   open the page, save it (⌘S / Ctrl+S), upload the file, Run now. The status becomes **Saved copy**.
4. **Sample pages (known answer).** On Pages, click **Load sample pages**. It adds two fictional pages
   with planted errors and starts a run.

   When the run finishes, expect exactly 3 open flags on `samples.content-checker.test/sample-ma/overview`,
   routed to **Sample Office (demo)**, and that page's score drops to 25:

   | Planted error | Flag |
   | --- | --- |
   | Overview says 60 credits, bulletin says 65 | Contradiction |
   | "Apply by March 1, 2025" | Outdated |
   | Same capstone paragraph on both pages | Duplicate |

   Remove the 2 sample pages on Pages when done; their flags leave the queue.
5. **Review queue.** Open a flag, read both sections, then Confirm or Dismiss with a note. Tick
   "Decided" to see it with your decision.
6. **Dashboard.** Open flags and confirm rates update. After 5 new decisions, or a run with changed
   content, the classifier shows a new model number.

## Command line

The pipeline steps the app runs can also be run on their own, with `docker compose exec app` in front:

| Command | What it does |
| --- | --- |
| `npm run ingest` | Fetch pages (or read `data/inbox/<page_id>.html` for blocked sites) into the data lake |
| `npm run analyze` | Extract facts, embed sections, compare, raise flags |
| `npm run review` | List open flags; `npm run review -- <flag_id> confirm "note"` (or `dismiss`) records a decision |
| `npm run train` | Retrain the flag classifier (needs 10+ reviews with both decisions) and rescore open flags |

## Without Docker

On macOS with Homebrew (elsewhere: MySQL 8.0.16+ and Node 24):

```bash
brew install mysql@8.0 node@24
```

```bash
export PATH="/opt/homebrew/opt/node@24/bin:/opt/homebrew/opt/mysql@8.0/bin:$PATH" && mysql.server start
```

```bash
mysql -u root < db/schema.sql && mysql -u root < db/seed.sql && mysql -u root < db/views.sql
```

```bash
mysql -u root -e "CREATE USER 'content_checker'@'localhost' IDENTIFIED BY 'pick-a-password'; GRANT ALL ON content_checker.* TO 'content_checker'@'localhost';"
```

Put that password in `DATABASE_URL` in `.env`, then:

```bash
npm install && npm run db:pull && npm run demo-pages && npm run build && npm run api
```

Open http://localhost:3001 (`API_PORT` in `.env` changes it). Run the command-line steps above without
`docker compose exec app`. Front-end hot reload: keep `npm run api` running and also run `npm run web`
(http://localhost:5173).

## Repo layout

```
api/         Express API (src/) and Prisma schema (prisma/)
web/         Vite + React app: review queue, pages, dashboard
pipeline/    ingest, fact extraction, embeddings, analysis, classifier, and their tests
db/          schema.sql, seed.sql, views.sql (summary tables and refresh event)
data/demo/   saved copies of the 8 blocked starting pages and 2 fictional sample pages
data/inbox/  saved HTML copies waiting to be ingested (gitignored)
data/lake/   raw HTML and extracted text (gitignored; in a Docker volume when run with Docker)
Dockerfile   the app image
docker-compose.yml   MySQL + app containers and their volumes
```
