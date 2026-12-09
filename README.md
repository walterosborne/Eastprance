# QMI Scorecard

The scorecard reports monthly cost, labor, quality, delivery, and safety metrics for Defense Systems. Users compare performance over time and narrow the results by division, business unit, or facility.

## How a metric reaches the dashboard

1. In OpenShift, OAuth2 Proxy handles sign-in through Microsoft Entra ID and forwards the request to Express. Express serves the compiled React app and its API. During local development, Vite serves the client and proxies API requests to Express.
2. The React app requests each metric from its API route. The route selects a server-side loader, which reads the source data or retrieves a previously loaded dataset. The route registrations in [server/index.js](server/index.js) show which loaders are active.
3. Before sending rows to the client, the API applies the facility, business unit, and division mappings for that dataset. Facility mapping removes excluded sites and retains the original facility name when assigning a group. [Facility grouping logic](server/facilityGroupingsRepository.js)
4. The client filters the returned rows and builds the monthly series for each card. This separates two common investigations. If a facility is missing from the API response, trace the loader and mappings. If it is present but the chart total looks wrong, trace the active filters and monthly calculation. [Dashboard](client/src/App.jsx) · [Monthly metric calculations](shared/scorecardMonths.mjs)

Division labels come from the Databricks `analytics.divisions` table (Id, Name). Each `analytics.divisiongroupings` row links a source label (Original) to a DivisionId. Run [the Databricks setup script](server/sql/create_qmi_division_groupings_databricks.sql) to create both tables and map HQ to Sector HQ. Canonical names match directly. Unlisted labels keep their source names. Changes are picked up on a fresh scorecard request after the five-minute lookup cache expires. The Division filter, division headings in the BU filter, and card breakdowns use the same labels.

Filter presets are stored separately from metric data. The API uses the signed-in user's Entra employeeId (MyID) to read and save up to three named presets in Databricks. [Preset storage](server/dashboardPresetsRepository.js)

## Metric data sources

| Metric | Source and processing |
| --- | --- |
| Controllable Costs | Databricks groups signed ledger amounts by fiscal period, cost center, and G/L account. The server reads the groups in pages from one ledger version, then applies the cost-center hierarchy, facility mapping, and controllability rules. [Cost loader](server/controllableCostsDatabricksRepository.js) |
| Labor Utilization | The API reads grouped hours from `templabor1124_2025` for 2025 and `templabor1124` for 2026 onward. The client calculates direct hours as a share of labor hours for the selected scope. [Labor loader](server/laborUtilizationNewRepository.js) |
| Customer Escapes | SQL Server supplies program and month history from the Quality Data Mart. The client groups reported escapes by the selected period and organization. [Escapes loader](server/customerEscapesRepository.js) |
| On Time Delivery | The Databricks OTD table holds contract commitments and actual deliveries in month columns. The client uses the two measures to calculate delivery performance. [OTD loader](server/otdRepository.js) |
| SIF, Potential SIF, and Near Miss Frequency Rate | SIF and Potential SIF use separate classifications from the same safety events dataset. The near-miss rate also uses monthly standard headcount from the fiscal month-end roster. [Safety loaders](server/sifRepository.js) |

## Data refresh

The card info tooltip shows the labor source update date, the cost or OTD table revision date, or the last successful dataset refresh for live cards. Labor updates during days 1–5 and OTD on the third Monday (Eastern calendar). Each projection uses the last published source date, so an overdue update stays visible until newer data arrives. Costs update one calendar day after fiscal month-end. QMI reads `common.core.enterprise_calendar` and uses the last `date_sql` before the next `fiscal_year_period` begins. If the calendar is unavailable or has no upcoming boundary, the tooltip displays the fiscal update rule.

**Metric caches.** Each Express process keeps the registered cost, delivery, escapes, and safety datasets in memory. It loads them at startup and refreshes them daily at 5 a.m. Eastern by default. A request for an empty cache starts a load. Concurrent requests for the same dataset share the in-progress load. A successful load replaces the cached data. A failed refresh records the error, and routes using the default cache settings surface it to the caller. [Cache and schedule](server/sqlDatasetCache.js)

**Labor dashboard response.** Each server preloads the grouped JSON response at startup and checks the snapshot version and grouping rules every five minutes. Requests share the first load and then receive the last successfully prepared response while checks run. A changed snapshot, mapping, or exclusion rebuilds the response. Diagnostics continue to read the source rows.

**2025 labor backfill and division comparison.** Fill in [labor.env](notebooks/labor/labor.env) in a local checkout. Run [01_backfill_2025](notebooks/labor/01_backfill_2025.ipynb) before [02_compare_divisions](notebooks/labor/02_compare_divisions.ipynb). The backfill uses the previous DBM, the original period format, and the same monthly roster matching rules as the live upload, using the notebook’s Python warehouse connection. The comparison writes one Excel sheet comparing original and current division hours by year and month, with both sources’ monthly totals repeated for each division. The API caches each Delta version separately, combines disjoint years, and takes its source update date from the current snapshot. Before the historical table exists, the API can serve current data alone.

**Labor snapshot.** Labor checks for changes at server startup and daily at 3 a.m. Eastern. The refresh compares the DBM source's latest update date and row count with the published snapshot metadata. A change to either value or to the facility-mapping version triggers a rebuild. [Refresh job](server/laborSnapshotRefresh.js)

**Roster use is restricted.** The fiscal month-end roster is approved only for Labor Utilization attribution and the monthly standard-headcount denominator for Near Miss Frequency Rate (NMFR), including diagnostics for those uses. NMFR uses the latest fiscal snapshot in each reporting month and counts only rows with `is_standard_headcount = 1`. A missing snapshot leaves the monthly rate unavailable. Card filters narrow the event count. The denominator is the included Defense Systems headcount for that month, with configured division exclusions applied.

During a rebuild, the server joins DBM labor actuals to the fiscal roster by employee MyID and labor month. The roster supplies division and business unit where available, with the labor row's hierarchy as fallback. Facility assignment follows these rules.

- A matching Defense roster location whose name contains `Telecommuting` resolves to **Remote/Telecommute**. Otherwise, a usable monthly roster city supplies the facility and its state.
- For a Weapon Systems row missing a monthly facility, the loader uses the employee's latest usable Defense roster location across months. That snapshot can be later than the labor month.
- Rows with no resolved facility appear as unmapped. The server aggregates hours before publication, so employee IDs stay out of the dashboard payload. [Roster matching](server/laborRosterDatabricksRepository.js)

The job writes the result to a staging table, checks row count and total hours, and confirms the DBM source stayed stable during the extract. It then replaces the published snapshot. The labor API pins one snapshot version per request and reads it in batches of 20,000 rows.

## Monthly KPIs and forecasts

Each card builds a monthly series from the filtered rows. The metric's processing and outlier rules determine which months are eligible for display. Outlier detection compares a completed month with recent history using the median and the spread around it. [Month selection](shared/scorecardMonths.mjs) · [Outlier calculation](shared/latestMonthOutlier.mjs)

The KPI summary compares the displayed month with the preceding calendar month and with the average of available values in the preceding 12 months. The displayed month is excluded from that average. The forecast uses the latest consecutive run of completed observations. When the model cannot produce a usable estimate, the summary can use an average. [KPI comparisons and forecast inputs](client/src/kpiComparison.mjs)

## Local development and diagnostics

From the repository root, configure the Databricks and SQL Server connections in the process environment or in `server/.env`. Values in that file take precedence. Start both workspaces from the root.

```sh
npm install
npm run dev
```

The root script starts Express and Vite together. Open the URL printed by Vite, normally `http://localhost:5173`.
