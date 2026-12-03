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
USING (VALUES ('C2 & Weapons Integration'), ('Sector HQ'),
              ('Strategic Deterrent Systems'), ('Weapon Systems')) AS seed(Name)
ON lower(trim(target.Name)) = lower(trim(seed.Name))
WHEN NOT MATCHED THEN INSERT (Name) VALUES (seed.Name);

-- Add source labels here. Each Original should point to exactly one DivisionId.
MERGE INTO integrated_operations_dev.analytics.divisiongroupings AS target
USING (
  SELECT aliases.Original, d.Id AS DivisionId
  FROM (VALUES ('HQ', 'Sector HQ')) AS aliases(Original, DivisionName)
  JOIN integrated_operations_dev.analytics.divisions AS d
    ON lower(trim(d.Name)) = lower(trim(aliases.DivisionName))
) AS seed
ON lower(trim(target.Original)) = lower(trim(seed.Original))
WHEN MATCHED THEN UPDATE SET DivisionId = seed.DivisionId
WHEN NOT MATCHED THEN INSERT (Original, DivisionId) VALUES (seed.Original, seed.DivisionId);
