-- Run in Databricks SQL. Names in divisions are also recognized as source values.
CREATE TABLE IF NOT EXISTS integrated_operations_dev.analytics.divisions (
  Id BIGINT GENERATED ALWAYS AS IDENTITY,
  Name STRING NOT NULL
) USING DELTA;

CREATE TABLE IF NOT EXISTS integrated_operations_dev.analytics.divisiongroupings (
  Original STRING NOT NULL,
  DivisionId BIGINT NOT NULL
) USING DELTA;

MERGE INTO integrated_operations_dev.analytics.divisions AS target
USING (
  SELECT 'C2 & Weapons Integration' AS Name
  UNION ALL SELECT 'Sector HQ'
  UNION ALL SELECT 'Strategic Deterrent Systems'
  UNION ALL SELECT 'Weapon Systems'
) AS seed
ON lower(trim(target.Name)) = lower(trim(seed.Name))
WHEN NOT MATCHED THEN INSERT (Name) VALUES (seed.Name);

-- Add source labels here. Each Original should point to exactly one DivisionId.
MERGE INTO integrated_operations_dev.analytics.divisiongroupings AS target
USING (
  SELECT 'HQ' AS Original, d.Id AS DivisionId
  FROM integrated_operations_dev.analytics.divisions AS d
  WHERE lower(trim(d.Name)) = 'sector hq'
) AS seed
ON lower(trim(target.Original)) = lower(trim(seed.Original))
WHEN MATCHED THEN UPDATE SET DivisionId = seed.DivisionId
WHEN NOT MATCHED THEN INSERT (Original, DivisionId) VALUES (seed.Original, seed.DivisionId);
