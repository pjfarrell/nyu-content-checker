-- NYU Content Checker: database schema
-- MySQL 8.0.16+ (CHECK constraints are enforced from 8.0.16).
-- Performance indexes and the fetch_log partitions are below; summary tables, procedures and events are in views.sql.
--
-- Conventions
--   * Table names are lowercase snake_case (safe on macOS/Windows, where MySQL folds table-name case).
--   * Nothing is ever hard-deleted: pages are removed with removed_at, sections are retired,
--     links/facts/flags are marked stale. So every foreign key uses the default RESTRICT action.
--     (MySQL also forbids ON DELETE/UPDATE actions on columns used in CHECK constraints.)
--   * Times are DATETIME in UTC, set by the application.
--   * Hashes are SHA-256, stored as 64 lowercase hex characters.

CREATE DATABASE IF NOT EXISTS content_checker
  DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE content_checker;

-- ---------------------------------------------------------------------------
-- office: a unit that owns web content and resolves flags
-- ---------------------------------------------------------------------------
CREATE TABLE office (
  office_id     INT UNSIGNED  NOT NULL AUTO_INCREMENT COMMENT 'Surrogate key',
  name          VARCHAR(120)  NOT NULL COMMENT 'Office name, e.g. "NYU Wagner Admissions"',
  contact_email VARCHAR(254)  NULL     COMMENT 'Where flag notifications go; NULL if not known yet',
  PRIMARY KEY (office_id),
  UNIQUE KEY uq_office_name (name)
) ENGINE=InnoDB COMMENT='Unit that owns web content. A page with no office (NULL) is "Unassigned".';

-- ---------------------------------------------------------------------------
-- site: one host whose user-added pages are checked
-- ---------------------------------------------------------------------------
CREATE TABLE site (
  site_id           INT UNSIGNED      NOT NULL AUTO_INCREMENT COMMENT 'Surrogate key',
  name              VARCHAR(120)      NOT NULL COMMENT 'Display name, e.g. "NYU Wagner"',
  base_url          VARCHAR(255) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL
                                      COMMENT 'Scheme + host, e.g. https://wagner.nyu.edu (hosts are case-insensitive)',
  default_office_id INT UNSIGNED      NULL     COMMENT 'Office given to new pages on this site unless a user picks another',
  is_active         BOOLEAN           NOT NULL DEFAULT TRUE COMMENT 'FALSE pauses every page on the site',
  page_cap          SMALLINT UNSIGNED NOT NULL DEFAULT 150  COMMENT 'Max monitored pages on this site (can be lowered to 50)',
  created_at        DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'When the site was first added',
  PRIMARY KEY (site_id),
  UNIQUE KEY uq_site_base_url (base_url),
  CONSTRAINT fk_site_default_office FOREIGN KEY (default_office_id) REFERENCES office (office_id),
  CONSTRAINT ck_site_page_cap CHECK (page_cap BETWEEN 1 AND 1000),
  CONSTRAINT ck_site_base_url CHECK (base_url REGEXP '^https?://[^/]+$')
) ENGINE=InnoDB COMMENT='A host (e.g. wagner.nyu.edu). Created when the first page from that host is added.';

-- ---------------------------------------------------------------------------
-- page: one URL a user added. The app never discovers URLs on its own.
-- ---------------------------------------------------------------------------
CREATE TABLE page (
  page_id          INT UNSIGNED      NOT NULL AUTO_INCREMENT COMMENT 'Surrogate key',
  site_id          INT UNSIGNED      NOT NULL COMMENT 'Site whose host matches the URL',
  url              VARCHAR(2048) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                                     COMMENT 'Full normalized URL; paths are case-sensitive, so binary collation',
  office_id        INT UNSIGNED      NULL     COMMENT 'Current owning office; NULL = Unassigned',
  category         VARCHAR(60)       NULL     COMMENT 'Page topic, e.g. admissions, degree requirements',
  added_by         VARCHAR(120)      NOT NULL COMMENT 'Staff member who added the page',
  is_monitored     BOOLEAN           NOT NULL DEFAULT TRUE COMMENT 'FALSE pauses checks without removing the page',
  added_at         DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'When the page was added',
  removed_at       DATETIME          NULL     COMMENT 'When a user removed it; NULL = still in the list. History is kept.',
  last_checked_at  DATETIME          NULL     COMMENT 'Last fetch attempt, whether or not the content changed',
  last_http_status SMALLINT UNSIGNED NULL     COMMENT 'HTTP status of the last fetch attempt (e.g. 200, 403)',
  PRIMARY KEY (page_id),
  UNIQUE KEY uq_page_url (url),
  CONSTRAINT fk_page_site   FOREIGN KEY (site_id)   REFERENCES site (site_id),
  CONSTRAINT fk_page_office FOREIGN KEY (office_id) REFERENCES office (office_id),
  CONSTRAINT ck_page_url CHECK (url REGEXP '^https?://'),
  CONSTRAINT ck_page_removed_after_added CHECK (removed_at IS NULL OR removed_at >= added_at),
  CONSTRAINT ck_page_http_status CHECK (last_http_status IS NULL OR last_http_status BETWEEN 100 AND 599)
) ENGINE=InnoDB COMMENT='A URL a staff member added to be checked. Re-adding a removed URL clears removed_at.';

-- ---------------------------------------------------------------------------
-- page_version: one row per distinct fetched content of a page. Links to the data lake.
-- ---------------------------------------------------------------------------
CREATE TABLE page_version (
  version_id    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Surrogate key; increases with time',
  page_id       INT UNSIGNED    NOT NULL COMMENT 'Page this content belongs to',
  content_hash  CHAR(64) CHARACTER SET ascii NOT NULL COMMENT 'SHA-256 of the extracted text; same hash as the latest version = no change',
  source        ENUM('fetch','upload') NOT NULL DEFAULT 'fetch' COMMENT 'fetch = downloaded by the checker; upload = saved from a browser by staff (site blocks automated fetches)',
  fetched_at    DATETIME        NOT NULL COMMENT 'When this content was first fetched or uploaded',
  last_modified DATETIME        NULL     COMMENT 'HTTP Last-Modified header, if the server sent one',
  raw_path      VARCHAR(512)    NOT NULL COMMENT 'Lake path of the raw HTML: raw/<site_id>/<page_id>/<hash>.html',
  text_path     VARCHAR(512)    NOT NULL COMMENT 'Lake path of the extracted text: text/<site_id>/<page_id>/<hash>.txt',
  PRIMARY KEY (version_id),
  CONSTRAINT fk_version_page FOREIGN KEY (page_id) REFERENCES page (page_id),
  CONSTRAINT ck_version_hash CHECK (content_hash REGEXP '^[0-9a-f]{64}$'),
  CONSTRAINT ck_version_raw_path  CHECK (raw_path  LIKE 'raw/%.html'),
  CONSTRAINT ck_version_text_path CHECK (text_path LIKE 'text/%.txt')
) ENGINE=InnoDB COMMENT='Structured record of one fetched content; the content itself lives in the data lake.';

-- ---------------------------------------------------------------------------
-- model_run: one analysis run and the configuration it used
-- ---------------------------------------------------------------------------
CREATE TABLE model_run (
  model_run_id     INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Surrogate key',
  llm_provider     VARCHAR(30)  NOT NULL COMMENT 'anthropic or openai',
  llm_model        VARCHAR(100) NOT NULL COMMENT 'LLM model id used in this run',
  embedding_model  VARCHAR(100) NOT NULL COMMENT 'Embedding model id used in this run',
  prompt_version   VARCHAR(20)  NOT NULL COMMENT 'Prompt set, e.g. v1 (pipeline/prompts/v1)',
  fewshot_version  VARCHAR(20)  NOT NULL COMMENT 'Few-shot example set built from past reviews ("retraining")',
  llm_call_budget  INT UNSIGNED NOT NULL COMMENT 'Max LLM calls allowed in this run',
  status           ENUM('running','finished','failed') NOT NULL DEFAULT 'running' COMMENT 'Run state',
  started_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'Run start',
  finished_at      DATETIME     NULL     COMMENT 'Run end; NULL while running',
  pages_processed  INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Pages whose content changed and were analyzed',
  llm_calls        INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'LLM calls actually made',
  PRIMARY KEY (model_run_id),
  CONSTRAINT ck_run_budget CHECK (llm_calls <= llm_call_budget),
  CONSTRAINT ck_run_finished CHECK (finished_at IS NULL OR finished_at >= started_at)
) ENGINE=InnoDB COMMENT='Each pipeline run. Confirm rate per run is derived from flag + review (summary table run_metrics in views.sql).';

-- ---------------------------------------------------------------------------
-- section: a chunk of a page, valid from the version where it appeared until the version where
-- it disappeared (a type-2 slowly changing dimension). Unchanged sections keep their row, so their
-- facts, embeddings, links and flags stay valid without re-analysis.
-- ---------------------------------------------------------------------------
CREATE TABLE section (
  section_id          BIGINT UNSIGNED   NOT NULL AUTO_INCREMENT COMMENT 'Surrogate key',
  page_id             INT UNSIGNED      NOT NULL COMMENT 'Page the section belongs to',
  first_version_id    BIGINT UNSIGNED   NOT NULL COMMENT 'Version in which this exact content first appeared',
  retired_version_id  BIGINT UNSIGNED   NULL     COMMENT 'First version without this content; NULL = current',
  position            SMALLINT UNSIGNED NOT NULL COMMENT 'Order on the page (in the latest version it appears in)',
  heading             VARCHAR(500)      NULL     COMMENT 'Heading text the section starts with, if any',
  body                TEXT              NOT NULL COMMENT 'Section text (derived from the lake text file)',
  content_hash        CHAR(64) CHARACTER SET ascii NOT NULL COMMENT 'SHA-256 of heading + body',
  category            VARCHAR(60)       NULL     COMMENT 'Topic, e.g. deadline, credits, contact (set by the analyzer)',
  analysis_version    VARCHAR(20)       NULL     COMMENT 'Analyzer version that last extracted facts from it; NULL = not analyzed yet',
  PRIMARY KEY (section_id),
  KEY ix_section_page_current (page_id, retired_version_id) COMMENT 'Current sections of a page (also serves fk_section_page)',
  CONSTRAINT fk_section_page    FOREIGN KEY (page_id)            REFERENCES page (page_id),
  CONSTRAINT fk_section_first   FOREIGN KEY (first_version_id)   REFERENCES page_version (version_id),
  CONSTRAINT fk_section_retired FOREIGN KEY (retired_version_id) REFERENCES page_version (version_id),
  CONSTRAINT ck_section_hash CHECK (content_hash REGEXP '^[0-9a-f]{64}$'),
  CONSTRAINT ck_section_retired_after_first CHECK (retired_version_id IS NULL OR retired_version_id > first_version_id)
) ENGINE=InnoDB COMMENT='Chunk of page text, versioned by validity range [first_version, retired_version).';

-- ---------------------------------------------------------------------------
-- section_embedding: vector for similarity search, one per section per embedding model
-- ---------------------------------------------------------------------------
CREATE TABLE section_embedding (
  section_id  BIGINT UNSIGNED   NOT NULL COMMENT 'Section embedded',
  model_name  VARCHAR(100)      NOT NULL COMMENT 'Embedding model id',
  dimensions  SMALLINT UNSIGNED NOT NULL COMMENT 'Vector length',
  embedding   BLOB              NOT NULL COMMENT 'float32 little-endian array, 4 bytes per dimension',
  created_at  DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'When the vector was computed',
  PRIMARY KEY (section_id, model_name),
  CONSTRAINT fk_embedding_section FOREIGN KEY (section_id) REFERENCES section (section_id),
  CONSTRAINT ck_embedding_length CHECK (LENGTH(embedding) = dimensions * 4)
) ENGINE=InnoDB COMMENT='Weak entity of section: a section can be re-embedded with a new model without losing the old vector.';

-- ---------------------------------------------------------------------------
-- fact: a structured claim the LLM pulled from a section. Contradictions are found in SQL:
-- the same subject_key with more than one distinct value_normalized among current facts.
-- ---------------------------------------------------------------------------
CREATE TABLE fact (
  fact_id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Surrogate key',
  section_id       BIGINT UNSIGNED NOT NULL COMMENT 'Section the claim comes from',
  model_run_id     INT UNSIGNED    NOT NULL COMMENT 'Run that extracted it',
  fact_type        ENUM('deadline','tuition','contact','requirement','date','other') NOT NULL COMMENT 'Kind of claim',
  subject_key      VARCHAR(200) CHARACTER SET ascii NOT NULL
                                   COMMENT 'Normalized subject, e.g. ba-mpa:application-deadline:fall-2027',
  value_normalized VARCHAR(500)    NOT NULL COMMENT 'Comparable value, e.g. 2027-01-15, 64 credits',
  value_raw        VARCHAR(1000)   NOT NULL COMMENT 'The words as they appear on the page',
  is_stale         BOOLEAN         NOT NULL DEFAULT FALSE COMMENT 'TRUE once the section is retired or re-extracted',
  created_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'When extracted',
  PRIMARY KEY (fact_id),
  KEY ix_fact_conflict (is_stale, subject_key, value_normalized, section_id) COMMENT 'Covering index for the fact-conflict GROUP BY',
  UNIQUE KEY uq_fact_section (fact_id, section_id) COMMENT 'Target of flag composite FKs: a flag''s fact must come from the flag''s section',
  CONSTRAINT fk_fact_section FOREIGN KEY (section_id)   REFERENCES section (section_id),
  CONSTRAINT fk_fact_run     FOREIGN KEY (model_run_id) REFERENCES model_run (model_run_id),
  CONSTRAINT ck_fact_subject_key CHECK (subject_key REGEXP '^[a-z0-9-]+(:[a-z0-9-]+)+$')
) ENGINE=InnoDB COMMENT='Structured claim (deadline, tuition, contact, requirement) extracted once per section content.';

-- ---------------------------------------------------------------------------
-- section_link: the LLM's judgment on one candidate pair of sections, stored once per pair
-- ---------------------------------------------------------------------------
CREATE TABLE section_link (
  section_a_id BIGINT UNSIGNED NOT NULL COMMENT 'Lower section id of the pair',
  section_b_id BIGINT UNSIGNED NOT NULL COMMENT 'Higher section id of the pair',
  link_type    ENUM('duplicate','contradiction','related','unrelated') NOT NULL
                               COMMENT 'LLM verdict; unrelated is stored so the pair is not asked again',
  similarity   DECIMAL(5,4)    NOT NULL COMMENT 'Cosine similarity of the two embeddings',
  confidence   DECIMAL(4,3)    NOT NULL COMMENT 'LLM confidence, 0 to 1',
  rationale    TEXT            NULL     COMMENT 'LLM explanation shown to the reviewer',
  model_run_id INT UNSIGNED    NOT NULL COMMENT 'Run that judged the pair',
  is_stale     BOOLEAN         NOT NULL DEFAULT FALSE COMMENT 'TRUE once either section is retired',
  created_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'When judged',
  PRIMARY KEY (section_a_id, section_b_id),
  CONSTRAINT fk_link_a   FOREIGN KEY (section_a_id) REFERENCES section (section_id),
  CONSTRAINT fk_link_b   FOREIGN KEY (section_b_id) REFERENCES section (section_id),
  CONSTRAINT fk_link_run FOREIGN KEY (model_run_id) REFERENCES model_run (model_run_id),
  CONSTRAINT ck_link_order CHECK (section_a_id < section_b_id),
  CONSTRAINT ck_link_similarity CHECK (similarity BETWEEN -1 AND 1),
  CONSTRAINT ck_link_confidence CHECK (confidence BETWEEN 0 AND 1)
) ENGINE=InnoDB COMMENT='Unordered pair of sections, stored once (a < b). Recursive M:N on section.';

-- ---------------------------------------------------------------------------
-- classifier_model: a trained flag classifier (predicts whether a reviewer will confirm a flag)
-- ---------------------------------------------------------------------------
CREATE TABLE classifier_model (
  classifier_model_id INT UNSIGNED  NOT NULL AUTO_INCREMENT COMMENT 'Surrogate key',
  algorithm           VARCHAR(40)   NOT NULL COMMENT 'e.g. logistic-regression',
  features            JSON          NOT NULL COMMENT 'Ordered feature names',
  weights             JSON          NOT NULL COMMENT 'Learned weights, same order as features, plus bias',
  n_samples           INT UNSIGNED  NOT NULL COMMENT 'Reviewed flags used for training',
  n_confirmed         INT UNSIGNED  NOT NULL COMMENT 'Of those, how many were confirmed',
  cv_accuracy         DECIMAL(4,3)  NULL     COMMENT 'Leave-one-out accuracy',
  baseline_accuracy   DECIMAL(4,3)  NULL     COMMENT 'Accuracy of always predicting the majority class',
  is_active           BOOLEAN       NOT NULL DEFAULT FALSE COMMENT 'The model used to score new flags (one at a time)',
  trained_at          DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'When trained',
  PRIMARY KEY (classifier_model_id),
  CONSTRAINT ck_classifier_counts CHECK (n_confirmed <= n_samples)
) ENGINE=InnoDB COMMENT='Each training run of the flag classifier. Retrained as reviews accumulate.';

-- ---------------------------------------------------------------------------
-- flag: a problem for an office to review
-- ---------------------------------------------------------------------------
CREATE TABLE flag (
  flag_id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Surrogate key',
  flag_type          ENUM('outdated','contradiction','duplicate') NOT NULL COMMENT 'Kind of problem',
  section_id         BIGINT UNSIGNED NOT NULL COMMENT 'Section the problem is on',
  related_section_id BIGINT UNSIGNED NULL     COMMENT 'Other section, for contradiction and duplicate',
  fact_id            BIGINT UNSIGNED NULL     COMMENT 'Fact in section_id behind the flag, if fact-based',
  related_fact_id    BIGINT UNSIGNED NULL     COMMENT 'Conflicting fact, for a fact-based contradiction',
  confidence         DECIMAL(4,3)    NOT NULL COMMENT 'Confidence 0 to 1 (1 for SQL fact conflicts)',
  rationale          TEXT            NULL     COMMENT 'Why it was flagged, shown to the reviewer',
  status             ENUM('flagged','assigned','under_review','resolved','dismissed') NOT NULL DEFAULT 'flagged'
                                     COMMENT 'Lifecycle: flagged > assigned > under_review > resolved | dismissed',
  assigned_office_id INT UNSIGNED    NULL     COMMENT 'Office the flag was routed to (kept even if the page later changes office)',
  model_run_id       INT UNSIGNED    NOT NULL COMMENT 'Run that raised the flag',
  is_stale           BOOLEAN         NOT NULL DEFAULT FALSE COMMENT 'TRUE once a section involved is retired',
  predicted_confirm  DECIMAL(4,3)    NULL     COMMENT 'Classifier probability that a reviewer confirms this flag',
  classifier_model_id INT UNSIGNED   NULL     COMMENT 'Classifier that produced predicted_confirm',
  created_at         DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'When raised',
  PRIMARY KEY (flag_id),
  KEY ix_flag_queue  (assigned_office_id, is_stale, status, predicted_confirm) COMMENT 'Office review queue (also serves fk_flag_office)',
  KEY ix_flag_dedupe (section_id, flag_type, related_section_id) COMMENT 'Is this flag already open? (also serves fk_flag_section)',
  CONSTRAINT fk_flag_section         FOREIGN KEY (section_id)         REFERENCES section (section_id),
  CONSTRAINT fk_flag_related_section FOREIGN KEY (related_section_id) REFERENCES section (section_id),
  -- Composite FKs: the fact must belong to the section the flag names (checked only when fact_id is set).
  CONSTRAINT fk_flag_fact            FOREIGN KEY (fact_id, section_id)                 REFERENCES fact (fact_id, section_id),
  CONSTRAINT fk_flag_related_fact    FOREIGN KEY (related_fact_id, related_section_id) REFERENCES fact (fact_id, section_id),
  CONSTRAINT fk_flag_office          FOREIGN KEY (assigned_office_id) REFERENCES office (office_id),
  CONSTRAINT fk_flag_run             FOREIGN KEY (model_run_id)       REFERENCES model_run (model_run_id),
  CONSTRAINT fk_flag_classifier      FOREIGN KEY (classifier_model_id) REFERENCES classifier_model (classifier_model_id),
  CONSTRAINT ck_flag_pair_needs_related CHECK (flag_type = 'outdated' OR related_section_id IS NOT NULL),
  CONSTRAINT ck_flag_duplicate_not_self CHECK (flag_type <> 'duplicate' OR related_section_id <> section_id),
  CONSTRAINT ck_flag_related_fact CHECK (related_fact_id IS NULL OR (fact_id IS NOT NULL AND related_section_id IS NOT NULL AND related_fact_id <> fact_id)),
  CONSTRAINT ck_flag_confidence CHECK (confidence BETWEEN 0 AND 1),
  CONSTRAINT ck_flag_predicted CHECK (predicted_confirm IS NULL OR predicted_confirm BETWEEN 0 AND 1)
) ENGINE=InnoDB COMMENT='A problem to review. A section can be flagged many times (e.g. by different runs).';

-- ---------------------------------------------------------------------------
-- review: a person's decision on a flag. The model never resolves a flag by itself.
-- ---------------------------------------------------------------------------
CREATE TABLE review (
  review_id  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Surrogate key',
  flag_id    BIGINT UNSIGNED NOT NULL COMMENT 'Flag decided',
  reviewer   VARCHAR(120)    NOT NULL COMMENT 'Name of the staff member (no login in this project)',
  decision   ENUM('confirm','dismiss') NOT NULL COMMENT 'confirm = real problem (fixed or to fix); dismiss = false alarm',
  note       TEXT            NULL     COMMENT 'Reviewer comment; also feeds few-shot examples',
  decided_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'When decided',
  PRIMARY KEY (review_id),
  CONSTRAINT fk_review_flag FOREIGN KEY (flag_id) REFERENCES flag (flag_id)
) ENGINE=InnoDB COMMENT='Human decision on a flag. Several reviews per flag are allowed (e.g. a reversed decision).';

-- ---------------------------------------------------------------------------
-- fetch_log: one row per fetch attempt (append-only). Partitioned by month for cheap retention
-- (drop a partition) and pruning. InnoDB partitioned tables cannot have foreign keys, so page_id
-- and version_id are checked by the pipeline, and no table references fetch_log.
-- ---------------------------------------------------------------------------
CREATE TABLE fetch_log (
  fetch_id    BIGINT UNSIGNED   NOT NULL AUTO_INCREMENT COMMENT 'Surrogate key',
  checked_at  DATETIME          NOT NULL COMMENT 'When the attempt was made (partition key)',
  page_id     INT UNSIGNED      NOT NULL COMMENT 'Page attempted (no FK: partitioned table)',
  http_status SMALLINT UNSIGNED NULL     COMMENT 'HTTP status; NULL if not sent (robots) or no answer',
  outcome     ENUM('new_version','unchanged','no_content','no_text') NOT NULL COMMENT 'What the attempt produced',
  source      ENUM('fetch','upload') NULL COMMENT 'Where the content came from, if any',
  version_id  BIGINT UNSIGNED   NULL     COMMENT 'Version written, for new_version (no FK: partitioned table)',
  PRIMARY KEY (fetch_id, checked_at),
  KEY ix_fetch_page_time (page_id, checked_at)
) ENGINE=InnoDB COMMENT='Fetch history, partitioned by month'
PARTITION BY RANGE COLUMNS (checked_at) (
  PARTITION p2026_11 VALUES LESS THAN ('2026-12-01'),
  PARTITION p2026_12 VALUES LESS THAN ('2027-01-01'),
  PARTITION p2027_01 VALUES LESS THAN ('2027-02-01'),
  PARTITION p2027_02 VALUES LESS THAN ('2027-03-01'),
  PARTITION p_future VALUES LESS THAN (MAXVALUE)
);
