# QMI Scorecard

The QMI Scorecard brings cost, labor, quality, delivery, and safety metrics into one dashboard. Use it to see how a metric changed this month, compare it with recent history, and explore which facilities or organizations contributed to the change.

## Walk through the dashboard

1. **Choose a scope.** Use the division, business unit, or facility filters to focus on the part of the organization you want to review. Facility groupings bring related sites together. Save a frequently used selection as a dashboard preset to reuse it on a later visit.
2. **Read a card from left to right.** The first value is the KPI for the labeled month, alongside its change from the previous month. The middle value averages the available observations from the preceding 12 months and compares the KPI with that average. The last value forecasts the following month and compares it with the KPI.
3. **Use the chart to explain the change.** Look at the monthly trend, the goal line where available, and the card’s breakdowns. For example, a drop in Labor Utilization means direct hours made up a smaller share of labor hours. Select a division or facility to see whether the drop also occurred within that group.

The KPI month printed on each card matters. Processing and outlier rules can affect which months appear. Forecasts use completed monthly observations and can fall back to an average when a model estimate is unavailable.

## Where the numbers come from

| Card | How the app gets its data |
| --- | --- |
| Controllable Costs | Reads grouped transactions from the Databricks ledger in bounded pages at one ledger version. Cost-center hierarchy, facility mappings, and cost classification determine which amounts roll up to each group. |
| Labor Utilization | Reads direct and indirect hours from the prepared Databricks labor snapshot, `templabor1124`. The snapshot already contains the organizational and facility assignments. |
| Customer Escapes | Reads program and month history from the Quality Data Mart in SQL Server. The dashboard groups the reported escapes for the selected scope. |
| On Time Delivery (OTD) | Reads contract commitments and actual deliveries from the Databricks OTD table. |
| SIF and Potential SIF | Both cards use the same classified Databricks safety events. Each displays its own incident category. |
| Near Miss Frequency Rate (NMFR) | Combines near-miss data with employee counts from the safety roster to calculate the rate. |

### How labor gets a facility

The snapshot refresh joins DBM labor actuals to the fiscal roster by employee MyID and labor month. A matching Defense roster row supplies the city and state. A location name containing “Telecommuting” assigns **Remote/Telecommute**. For Weapon Systems rows without a usable monthly facility, the refresh looks up that employee’s latest usable Defense roster location across months. Other unresolved locations appear as unmapped. The published snapshot groups the hours and leaves employee IDs out of the dashboard payload.

The server checks the labor source at **3 a.m. Eastern**. It uses the source update date, row count, and facility-mapping version to decide whether to rebuild. A rebuild writes a staging table and reconciles row counts and hours before replacing the published snapshot. Separately, the server warms its registered metric caches at startup and schedules their daily refresh for **5 a.m. Eastern** by default.

## Follow a request through the code

In OpenShift, the browser reaches OAuth2 Proxy through the public route. Microsoft Entra ID handles sign-in, and the proxy forwards authenticated requests to Express. Express serves the built React client and the dashboard API. Presets are stored in Databricks.

| To trace a question | Start here |
| --- | --- |
| Which cards, filters, and charts does the user see? | [React dashboard](client/src/App.jsx) |
| Which API route and data source feed a card? | [Express routes and dataset registration](server/index.js) |
| Which rows belong to a month, and how are KPI comparisons calculated? | [Monthly metric rules](shared/scorecardMonths.mjs) and [KPI comparisons](client/src/kpiComparison.mjs) |
| When do values refresh? | [Dataset cache](server/sqlDatasetCache.js) and [labor snapshot refresh](server/laborSnapshotRefresh.js) |
| Why did labor land at a particular facility? | [Roster matching rules](server/laborRosterDatabricksRepository.js) |

## Run and investigate locally

From the repository root, configure the data connections in `server/.env` or the process environment. When present, `server/.env` takes precedence. Live data requires access to the configured Databricks warehouse and SQL Server sources.

```sh
npm install
npm run dev
```

Open the local URL printed by Vite (default `http://localhost:5173`). The root command starts both Vite and Express, and Vite forwards API requests to the server.

Two diagnostic pages are available by direct URL in local development:

- **`/labor-test`** compares roster coverage and provides Excel downloads. In the new-roster workbook, **Facility matches by division** shows exact-month, historical, telecommute, and total matched percentages. The denominator is all grouped labor rows assigned to each division.
- **`/outlier-test`** explains monthly outlier decisions. Its workbook includes the latest cutoffs, historical ranges, and the share of months flagged for each metric.

Maintain this README as the application walkthrough. Earlier deployment and infrastructure notes are archived in [OPENSHIFT.md](OPENSHIFT.md).
