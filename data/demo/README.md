# Demo pages

Copies of the 8 starting pages whose sites block automated fetching (Wagner, CAS, Silver), saved from a
browser on 12/16/26 ("Web Page, HTML Only"). Named by `page_id` from `db/seed.sql`. Public pages only;
the bot-check `?challenge=` ID was removed from their links (the extracted text is unchanged).

`npm run demo-pages` copies them into `data/inbox/`, where the pipeline reads uploads. It never
overwrites a file already there.

## Sample pages (`samples/`)

Two fictional pages ("Sample MA in Data Policy", Sample University; neither exists) with one planted
error of each kind, to show that flags are made properly. `npm run demo-samples` adds them on the host
`samples.content-checker.test` (a `.test` name never resolves, so they use the saved-copy path), owned by
"Sample Office (demo)". After the next run, the overview page has exactly 3 flags: contradiction
(60 vs 65 credits), outdated (deadline March 1, 2025) and duplicate (capstone paragraph).
