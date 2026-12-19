-- Selective materialization. MySQL has no materialized views, so these are summary tables
-- refreshed by a stored procedure: hourly by the event scheduler, and at the end of every analyze run.
-- Run after schema.sql:  mysql -u root < db/views.sql
USE content_checker;

DROP TABLE IF EXISTS office_flag_summary, run_metrics, page_score;

CREATE TABLE office_flag_summary (
  office_id    INT UNSIGNED NOT NULL COMMENT '0 = Unassigned',
  flag_type    ENUM('outdated','contradiction','duplicate') NOT NULL,
  open_flags   INT UNSIGNED NOT NULL,
  oldest_open  DATETIME     NOT NULL,
  refreshed_at DATETIME     NOT NULL,
  PRIMARY KEY (office_id, flag_type)
) ENGINE=InnoDB COMMENT='Summary: open flags per office and type (office dashboards)';

CREATE TABLE run_metrics (
  model_run_id  INT UNSIGNED NOT NULL,
  analyzer      VARCHAR(100) NOT NULL,
  flags_raised  INT UNSIGNED NOT NULL,
  reviewed      INT UNSIGNED NOT NULL,
  confirmed     INT UNSIGNED NOT NULL,
  confirm_rate  DECIMAL(4,3) NULL COMMENT 'confirmed / reviewed; NULL until something is reviewed',
  refreshed_at  DATETIME     NOT NULL,
  PRIMARY KEY (model_run_id)
) ENGINE=InnoDB COMMENT='Summary: how many of each run''s flags reviewers confirmed (compares analyzer versions)';

CREATE TABLE page_score (
  page_id          INT UNSIGNED NOT NULL,
  current_sections INT UNSIGNED NOT NULL,
  open_flags       INT UNSIGNED NOT NULL,
  confirmed_flags  INT UNSIGNED NOT NULL,
  confidence_score DECIMAL(5,1) NOT NULL COMMENT '100 x (1 - open flags / current sections), floored at 0',
  refreshed_at     DATETIME     NOT NULL,
  PRIMARY KEY (page_id)
) ENGINE=InnoDB COMMENT='Summary: content confidence score per page';

DROP PROCEDURE IF EXISTS refresh_summaries;
DELIMITER //
CREATE PROCEDURE refresh_summaries()
BEGIN
  DECLARE t DATETIME DEFAULT UTC_TIMESTAMP();
  START TRANSACTION;
  DELETE FROM office_flag_summary;
  INSERT INTO office_flag_summary
  SELECT COALESCE(assigned_office_id, 0), flag_type, COUNT(*), MIN(created_at), t
  FROM flag
  WHERE is_stale = FALSE AND status IN ('flagged','assigned','under_review')
  GROUP BY COALESCE(assigned_office_id, 0), flag_type;

  DELETE FROM run_metrics;
  INSERT INTO run_metrics
  SELECT r.model_run_id, CONCAT(r.llm_provider, '/', r.llm_model),
         COUNT(f.flag_id),
         COUNT(d.flag_id),
         COALESCE(SUM(d.decision = 'confirm'), 0),
         ROUND(SUM(d.decision = 'confirm') / NULLIF(COUNT(d.flag_id), 0), 3),
         t
  FROM model_run r
  -- Flags withdrawn before anyone reviewed them (stale, no review) never reached a reviewer: not counted.
  LEFT JOIN flag f ON f.model_run_id = r.model_run_id
              AND (f.is_stale = FALSE OR EXISTS (SELECT 1 FROM review v3 WHERE v3.flag_id = f.flag_id))
  LEFT JOIN (  -- latest decision per flag
    SELECT v.flag_id, v.decision FROM review v
    WHERE v.review_id = (SELECT MAX(v2.review_id) FROM review v2 WHERE v2.flag_id = v.flag_id)
  ) d ON d.flag_id = f.flag_id
  GROUP BY r.model_run_id, r.llm_provider, r.llm_model;

  DELETE FROM page_score;
  INSERT INTO page_score
  SELECT p.page_id,
         (SELECT COUNT(*) FROM section s WHERE s.page_id = p.page_id AND s.retired_version_id IS NULL) AS cs,
         (SELECT COUNT(*) FROM flag f JOIN section s ON s.section_id = f.section_id
           WHERE s.page_id = p.page_id AND f.is_stale = FALSE AND f.status IN ('flagged','assigned','under_review')) AS ofl,
         (SELECT COUNT(*) FROM flag f JOIN section s ON s.section_id = f.section_id
           WHERE s.page_id = p.page_id AND f.status = 'resolved') AS cf,
         0, t
  FROM page p WHERE p.removed_at IS NULL;
  UPDATE page_score SET confidence_score = ROUND(GREATEST(0, 100 * (1 - open_flags / GREATEST(current_sections, 1))), 1);
  COMMIT;
END//

-- Keeps one empty partition ahead: splits p_future so next month gets its own partition.
DROP PROCEDURE IF EXISTS add_fetch_log_partition//
CREATE PROCEDURE add_fetch_log_partition()
BEGIN
  DECLARE last_bound DATE;
  DECLARE next_bound DATE;
  SELECT MAX(STR_TO_DATE(TRIM(BOTH '''' FROM PARTITION_DESCRIPTION), '%Y-%m-%d')) INTO last_bound
  FROM information_schema.PARTITIONS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'fetch_log' AND PARTITION_NAME <> 'p_future';
  -- keep at least two future months covered
  WHILE last_bound < DATE_ADD(DATE_FORMAT(UTC_DATE(), '%Y-%m-01'), INTERVAL 3 MONTH) DO
    SET next_bound = DATE_ADD(last_bound, INTERVAL 1 MONTH);
    SET @ddl = CONCAT('ALTER TABLE fetch_log REORGANIZE PARTITION p_future INTO (',
      'PARTITION p', DATE_FORMAT(last_bound, '%Y_%m'), ' VALUES LESS THAN (''', next_bound, '''), ',
      'PARTITION p_future VALUES LESS THAN (MAXVALUE))');
    PREPARE s FROM @ddl; EXECUTE s; DEALLOCATE PREPARE s;
    SET last_bound = next_bound;
  END WHILE;
END//
DELIMITER ;

-- Scheduled jobs (MySQL event scheduler is ON by default in 8.0).
DROP EVENT IF EXISTS ev_refresh_summaries;
-- First run an hour from now: firing at creation would race the CALL below (deadlock on a fresh load).
CREATE EVENT ev_refresh_summaries ON SCHEDULE EVERY 1 HOUR STARTS CURRENT_TIMESTAMP + INTERVAL 1 HOUR DO CALL refresh_summaries();
DROP EVENT IF EXISTS ev_fetch_log_partitions;
CREATE EVENT ev_fetch_log_partitions ON SCHEDULE EVERY 1 MONTH STARTS '2027-01-01 00:00:00' DO CALL add_fetch_log_partition();
-- Retention (not scheduled): ALTER TABLE fetch_log DROP PARTITION p2026_11;  -- deletes a month instantly

CALL refresh_summaries();
CALL add_fetch_log_partition();
