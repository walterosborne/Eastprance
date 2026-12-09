"""Labor attribution for the backfill and comparison notebooks."""
from collections import defaultdict
from decimal import Decimal
import json
import re


def clean(value):
    return str(value or "").strip()


def read_matches(cur, table, ids, period_bounds=None):
    matches = {}
    ids = sorted(ids)
    for offset in range(0, len(ids), 500):
        params = {"ids": json.dumps(ids[offset:offset + 500])}
        period_filter = ""
        if period_bounds:
            params["first"], params["last"] = period_bounds
            period_filter = "AND year(effective_date)*100 + month(effective_date) BETWEEN :first AND :last"
        cur.execute(f"""
            WITH ranked AS (
                SELECT upper(trim(cast(myid AS STRING))) AS employee,
                       cast(effective_date AS DATE) AS day, org_structure_lvl2 AS sector,
                       org_structure_lvl3 AS division, org_structure_lvl4 AS bu,
                       work_city, work_state_code, location_name,
                       dense_rank() OVER (
                           PARTITION BY upper(trim(cast(myid AS STRING))), year(effective_date), month(effective_date)
                           ORDER BY effective_date DESC, is_standard_headcount DESC, worker_id DESC
                       ) AS priority
                FROM {table}
                WHERE effective_date IS NOT NULL
                  AND upper(trim(cast(myid AS STRING))) IN
                      (SELECT explode(from_json(:ids, 'array<string>')))
                  {period_filter}
            )
            SELECT employee, day, sector, division, bu, work_city, work_state_code, location_name
            FROM ranked WHERE priority = 1
        """, params)
        ties = defaultdict(list)
        for employee, day, sector, division, bu, city, state, location in cur.fetchall():
            remote = "TELECOMMUTING" in clean(location).upper()
            place = ("Remote/Telecommute", "") if remote else (clean(city), clean(state))
            ties[employee, day.year, day.month].append((day, clean(sector), clean(division), clean(bu), place))
        for key, rows in ties.items():
            sectors = {"DEFENSE" in row[1].upper() for row in rows if row[1]}
            defense = next(iter(sectors)) if len(sectors) == 1 else None
            def unique(index):
                values = {row[index].upper(): row[index] for row in rows if row[index]}
                return next(iter(values.values())) if defense and len(values) == 1 else None
            places = {(city.upper(), state.upper()): (city, state) for *_, (city, state) in rows}
            place = next(iter(places.values())) if defense and len(places) == 1 else None
            if place and place[0].upper() in {"", "UNKNOWN CITY", "UNKNOWN", "N/A"}:
                place = None
            matches[key] = (defense, unique(2), unique(3), place, rows[0][0])
    return matches


def match(rows, operation, cur, table):
    if operation not in {"snapshot", "division_hours"}:
        raise ValueError("Unknown roster operation")
    if not rows:
        return []
    ids = {clean(row["my_id"]).upper() for row in rows} - {""}
    periods = [row["year"] * 100 + row["month"] for row in rows]
    monthly = read_matches(cur, table, ids, (min(periods), max(periods)))
    totals = defaultdict(Decimal)
    unresolved = defaultdict(Decimal)
    division_hours = defaultdict(Decimal)
    for row in rows:
        employee = clean(row["my_id"]).upper()
        year, month = row["year"], row["month"]
        defense, division, bu, place, _ = monthly.get((employee, year, month), (None,) * 5)
        if defense is None:
            defense = clean(row.get("cost_center_sector")).upper() == "NGRBT"
        if not defense:
            continue
        division = division or row.get("division")
        if operation == "division_hours":
            division_hours[year, month, division or ""] += Decimal(str(row["entered_hours"]))
            continue
        base = (year, month, division, bu or row.get("business_unit"), row["cost_center"], row["labor_category"])
        hours = Decimal(str(row["entered_hours"]))
        if not place and employee and re.sub(r"^DS\s+", "", clean(division).upper()) == "WEAPON SYSTEMS":
            unresolved[employee, base] += hours
        else:
            totals[base + (place or ("", ""))] += hours
    if operation == "division_hours":
        return [dict(year=y, month=m, division=d, entered_hours=hours) for (y,m,d), hours in division_hours.items()]
    history = read_matches(cur, table, {employee for employee, _ in unresolved})
    latest = {}
    for (employee, _, _), (_, _, _, place, day) in history.items():
        if place and (employee not in latest or day > latest[employee][0]):
            latest[employee] = (day, place)
    for (employee, base), hours in unresolved.items():
        totals[base + latest.get(employee, (None, ("", "")))[1]] += hours
    columns = ("year", "month", "division", "business_unit", "cost_center", "labor_category", "facility", "facility_state")
    return [dict(zip(columns, key), entered_hours=float(hours)) for key, hours in totals.items()]
