-- Run in Databricks SQL before updating QMI. Both grouping tables must exist.
-- Excluded applies to the entire named division or BU, including all its aliases.
-- Rerunning this migration preserves exclusions you have already set.

ALTER TABLE integrated_operations_dev.analytics.divisiongroupings
SET TBLPROPERTIES ('delta.feature.allowColumnDefaults' = 'supported');

BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM integrated_operations_dev.information_schema.columns
    WHERE table_schema = 'analytics' AND table_name = 'divisiongroupings' AND lower(column_name) = 'excluded'
  ) THEN
    ALTER TABLE integrated_operations_dev.analytics.divisiongroupings ADD COLUMNS (Excluded BOOLEAN);
  END IF;
END;

ALTER TABLE integrated_operations_dev.analytics.divisiongroupings
ALTER COLUMN Excluded SET DEFAULT FALSE;

UPDATE integrated_operations_dev.analytics.divisiongroupings
SET Excluded = FALSE WHERE Excluded IS NULL;

ALTER TABLE integrated_operations_dev.analytics.bugroupings
SET TBLPROPERTIES ('delta.feature.allowColumnDefaults' = 'supported');

BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM integrated_operations_dev.information_schema.columns
    WHERE table_schema = 'analytics' AND table_name = 'bugroupings' AND lower(column_name) = 'excluded'
  ) THEN
    ALTER TABLE integrated_operations_dev.analytics.bugroupings ADD COLUMNS (Excluded BOOLEAN);
  END IF;
END;

ALTER TABLE integrated_operations_dev.analytics.bugroupings
ALTER COLUMN Excluded SET DEFAULT FALSE;

UPDATE integrated_operations_dev.analytics.bugroupings
SET Excluded = FALSE WHERE Excluded IS NULL;

-- Example only. Set TRUE or FALSE on every mapping for the chosen group ID.
-- UPDATE integrated_operations_dev.analytics.divisiongroupings
-- SET Excluded = TRUE WHERE DivisionId = <division_id>;
-- UPDATE integrated_operations_dev.analytics.bugroupings
-- SET Excluded = TRUE WHERE BusinessUnitId = <business_unit_id>;
-- For a group with no aliases, add a grouping row with its name as Original,
-- its existing group ID, and Excluded = TRUE.
