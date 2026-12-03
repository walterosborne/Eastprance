# QMI Scorecard — Card Data Sources

Data sources used for the project are listed below, along with their database within server `RSSVAG-DB0262` in parentheses when applicable.

## Forecasting (ARIMA)

QMI forecasts use an ARIMA(1,0,1) time-series model through the open-source JavaScript `arima` package (`arima/async`). ARIMA uses the previous observation and previous forecast error to estimate the next period, allowing it to respond to recent movement while damping short-term noise. The same forecasting helper is used across Controllable Costs, Labor Utilization, SIF/pSIF, NMFR, and OTD. QMI requires at least 10 valid observations before fitting ARIMA; with fewer than 10, the expected value falls back to the arithmetic average of the available observations.

## Recent Month Processing Adjustments

The application compares the most recent month to historical data by calculating a Median Absolute Deviation then using it to approximate the standard deviation (instead of calculating the SD directly and being prone to extreme values skewing the mean). If the most recent month is greater than 3.5 approximated SDs from the median, then the month is removed from view and help tooltips indicate the recent data is still processing.

## Controllable Costs

Controllable cost data comes from SAP transaction details in Databricks. The scorecard reports monthly facility costs for the CWI and SDS divisions from January 2025 through the most recent completed month.

- **`source_systems_dev.sql_central_integration.lfc_transaction_details_s3` (Databricks)** — Contains signed cost amounts, fiscal years and posting periods, posting cost centers, G/L accounts, and descriptions. The scorecard sums `KSL` by fiscal year, posting period, cost center, and G/L account and applies each division’s facility cost account rules.

| Field | Column Name in Table | Description |
| --- | --- | --- |
| Year | `GJAHR` | Fiscal year associated with the transaction. |
| Posting Period | `POPER` | Fiscal posting period used as the reporting month. |
| Cost Amount | `KSL` | The signed SAP cost amount for the transaction. |
| Posting Cost Center | `RCNTR` | The cost center the transaction was posted against. Used to identify facility, division, and business unit. |
| G/L Account | `RACCT` | The general ledger account associated with the transaction. Used to select and classify facility-related costs. |
| G/L Description | `GL_TXT50` | Description of the G/L account associated with the transaction. |

- **`integrated_operations_dev.analytics.costcenterkey` (Databricks)** — A hardcoded key between cost centers and facilities, obtained from Rates and Budget. Selected central SDS cost centers are assigned to Strategic Deterrent Facility/Operations.

| Field | Column Name in Table | Description |
| --- | --- | --- |
| Cost Center | `Cost Center` | Posting cost center used to join SAP transactions to a facility. |
| Facility Address | `Address` | Facility associated with the cost center. |
| City | `City` | City associated with the facility. |
| State | `State` | State associated with the facility. |

- **`rpt.cost_center_load_hierarchy` (SQL Database: `DTO_Business_Management`)** — Maps posting cost centers to division and business unit using the latest Defense Systems hierarchy row for each cost center.

| Field | Column Name in Table | Description |
| --- | --- | --- |
| Cost Center | `COST_CENTER` | Cost center used to join the hierarchy to the SAP transaction data. |
| Division | `LEV03_DESC` | The division associated with the posting cost center. |
| Business Unit | `LEV04_DESC` | The business unit associated with the posting cost center. |

- **`integrated_operations_dev.analytics.cost_element_key` and `integrated_operations_dev.analytics.cost_category_key` (Databricks)** — These are extracts of an assessment completed in 2022 which identified cost elements as controllable or uncontrollable. This assessment can be found at `data/controllable_assessment.xlsx`. The scorecard uses the cost element classification first, then the cost category if the element has no usable classification. Costs with neither classification are marked `Unclassified`.

### **cost_category_key Metadata**

| Field | Column Name in Table | Description |
| --- | --- | --- |
| Cost Category | `Cost Category` | An umbrella category type, starting with a number then text. |
| Controllable | `Controllable` | The category's status as generally controllable or not, as the strings 'Controllable' or 'Uncontrollable'. |

### **cost_element_key Metadata**

| Field | Column Name in Table | Description |
| --- | --- | --- |
| Cost Category | `Cost Category` | The umbrella category the specific cost corresponds to. Matches cost_category_key. |
| Cost Element | `Cost Element` | The numerical code which identifies the cost account, and column for joining with cost data. |
| Cost Element Description | `Cost Element Description` | A text description of the cost. |
| Controllable | `Controllable` | The category's status as generally controllable or not, as the strings 'Controllable' or 'Uncontrollable'. |

## Safety Metrics

All safety metrics, including pSIF, SIF, and Near Miss are collected [here](https://oursites.myngc.com/DS/EHS/Tools/CEHS%20Metrics%20Data%20Collection/NM/NearMissCompliation.xlsx), an Excel sheet updated 2-3 times per month. The Excel sheet is then uploaded to SQL.

The same safety event data supports all three metrics.

<dl>
<dt>SIF</dt>
<dd>Reports events identified as an actual Significant Injury or Fatality</dd>
<dt>pSIF</dt>
<dd>Reports events identified as having the potential for a Significant Injury or Fatality and excludes events already classified as an actual SIF.</dd>
<dt>Near Miss Frequency Rate</dt>
<dd>Combines recorded near miss events with Defense Systems roster information and working days.</dd>
</dl>

<Callout type="info" title="Future Steps">
Data will be maintained in Cority starting in 2027.
</Callout>

- **`qmi.safety_events` (SQL Database: `ecosystem_source`)** — An extract of the Excel file linked above. Contains the event date, organizational information, location, and the classifications needed to identify SIF, pSIF, and Near Miss events.

| Field | Column Name in Table | Description |
| --- | --- | --- |
| Event Date | `Date` | Date of the safety event. Used to report results by month, quarter, and year. |
| Division | `Division` | Division associated with the event. |
| Site | `Site` | Site associated with the event. |
| SIF | `SIF` | Flag identifying an actual Significant Injury or Fatality event. |
| pSIF | `pSIF` | Flag identifying an event with the potential for a Significant Injury or Fatality. |
| Near Miss | `Near Miss` | Flag identifying an event recorded as a near miss. |

- **Fiscal month-end roster (Databricks)** — Provides monthly standard headcount for Defense Systems. QMI uses the latest `effective_date` for each month, limits the sector using `org_structure_lvl2`, and counts rows with `is_standard_headcount = 1`. Division exclusions use `org_structure_lvl3`.

Monthly NMFR is `(200,000 × near misses in the month) / (standard headcount for the month × 8 × weekdays in the month)`. A month without a published snapshot has no rate. The diagnostic workbook also reports the trailing 12-month near-miss count.

## On Time Delivery (OTD)

Absolute source of truth is [this Excel sheet](https://ngc.sharepoint.us/:x:/r/teams/DSSectorMI/Shared%20Documents/General/2%20%20ID%20Contract%20Commit%20Performance.xlsx?d=w77e1d2579302471fa8f9ba8f453d0d1b&csf=1&web=1&e=xWNObo). Updated at least monthly, contains selected business units.

The source workbook is normalized before being uploaded to SQL so that the different business unit sheets use a common structure. QMI compares the units identified as `Contract Commitment` against the corresponding `Actuals Delivered` values over time.

- **`qmi.otd` (SQL Database: `ecosystem_source`)** — Extract of above; program, business unit, project, site, month, committed units, and actual delivered units.

| Field | Column Name in Table | Description |
| --- | --- | --- |
| Timeline | `Timeline` | Identifies whether the row contains Contract Commitment or Actuals Delivered values. |
| Program | `Program` | The program associated with the delivery commitment. |
| Business Unit | `BU` | The business unit associated with the program. |
| Project | `Project ID` | Project identifier associated with the delivery. |
| Site | `Site` | Site associated with the program or delivery. |
| Type | `Type` | Delivery type or grouping supplied by the source workbook where available. |
| Monthly Units | `JAN - DEC` | Monthly committed or delivered units, depending on the Timeline value. |
| Year | `Year` | Reporting year associated with the monthly values. |

## Labor Utilization

Labor utilization data comes from actual labor hours in DBM. QMI calculates direct labor utilization as direct labor hours divided by total labor hours.

- **`rpt.actuals_load_resource_management` (SQL Database: `DTO_Business_Management`)** — The labor actuals source. Contains the reporting period, charged cost center, labor category, and entered hours used for the metric.

| Field | Column Name in Table | Description |
| --- | --- | --- |
| Period | `Period` | Reporting month and year associated with the labor hours. |
| Cost Center | `Cost_Center` | Cost center charged by the labor actual. |
| MyID | `MYID` | Employee identifier used to match labor hours to the roster for the reporting month. |
| Labor Category | `Labor_Category` | Source labor classification. Values are normalized into direct, indirect, or other labor. |
| Entered Hours | `Hours` | Actual labor hours summed for labor utilization reporting. |

- **`rpt.cost_center_load_hierarchy` (SQL Database: `DTO_Business_Management`)** — Maps each cost center to Division and Business Unit. The latest hierarchy row provides these values when the monthly roster does not supply them.

| Field | Column Name in Table | Description |
| --- | --- | --- |
| Cost Center | `COST_CENTER` | Cost center used to join the hierarchy to the labor actuals. |
| Division | `LEV03_DESC` | The division associated with the cost center. |
| Business Unit | `LEV04_DESC` | The business unit associated with the cost center. |

- **Fiscal month-end roster (Databricks)** — The fiscal month-end roster is approved only for Labor Utilization attribution and the monthly standard-headcount denominator for Near Miss Frequency Rate (NMFR), including diagnostics for those uses. Maps each employee's labor hours to a facility using MyID and reporting month. The roster also supplies Division and Business Unit.

| Field | Column Name in Table | Description |
| --- | --- | --- |
| MyID | `myid` | Employee identifier used to join the roster to the labor actuals. |
| Snapshot Date | `effective_date` | Date of the roster record used to match the labor month. |
| Sector | `org_structure_lvl2` | Sector associated with the employee. |
| Division | `org_structure_lvl3` | Division associated with the employee. |
| Business Unit | `org_structure_lvl4` | Business unit associated with the employee. |
| City | `work_city` | City associated with the employee and used as the facility label. |
| State | `work_state_code` | State associated with the facility. |
| Location Name | `location_name` | Values containing `Telecommuting` are shown as `Remote/Telecommute`. |

For Weapon Systems, if the roster does not provide a facility for the labor month, QMI uses the employee's most recent usable Defense roster location. Labor hours without a facility match are shown as `Unmapped`.

- **`integrated_operations_dev.analytics.templabor1124` (Databricks)** — The table used by the labor utilization card. Contains entered hours grouped by year, month, Division, Business Unit, cost center, facility, state, and labor category. Labor categories are grouped as `Labor Direct`, `Labor Indirect`, or `Other`. All three are included in total labor hours.

## Customer Escapes

Customer escapes data comes from the Quality Data Mart. QMI calculates monthly customer escapes as the sum of reported defective delivered units for software, hardware, and documentation. These counts use the V02 measures, which already include units with significant defects.

- **`QAF_RawData.PMDH_Program_MonthYear_Data_History` (SQL Server: Quality Data Mart)** — Contains the reported counts by program and month. QMI uses level 4 records for the three measures below.

| Field | Column Name in Table | Description |
| --- | --- | --- |
| Program | `PMDH_PROG_ID` | Program associated with the reported escapes. |
| Measure | `PMDH_DATV_ID` | Identifies software (`148`), hardware (`151`), or documentation (`154`) escapes. |
| Reported Units | `PMDH_Data_Value` | Number of defective delivered units reported for the measure. |

- **`QAF_RawData.MYDT_Month_Year_Date` (SQL Server: Quality Data Mart)** — Maps `PMDH_MYDT_ID` to the reporting month using `MYDT_ID`. QMI uses `MYDT_From_DT` to include records from January 2025 through the current month.

- **`QAF_RawData.PCMY_Program_Configuration_Month_Year` (SQL Server: Quality Data Mart)** — Maps `PMDH_PCMY_ID` to the program configuration for the reporting month using `PCMY_ID`. QMI uses records with a status of `FINAL` and a sector of `Defense Systems`.

| Field | Column Name in Table | Description |
| --- | --- | --- |
| Division | `PCMY_PROG_Division` | Division associated with the program. CWI and GBMR are grouped as C2 & Weapons Integration, SDS as Strategic Deterrent Systems, and WS as Weapon Systems. |
| Business Unit | `PCMY_PROG_BusinessUnit` | Business unit associated with the program. |
| Facility | `PCMY_PROG_Campus` | Campus associated with the program and used as the facility label. |
