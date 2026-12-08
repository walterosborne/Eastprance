from contextlib import contextmanager
from pathlib import Path

import pyodbc
from databricks import sql
from dotenv import dotenv_values


HERE = Path(__file__).resolve().parent
CONFIG = dotenv_values(HERE / "labor.env", interpolate=False)
SCHEMA = "integrated_operations_dev.analytics"
CURRENT = SCHEMA + ".templabor1124"
HISTORY = SCHEMA + ".templabor1124_2025"


def required(key):
    value = CONFIG.get(key)
    if not value:
        raise ValueError(f"Fill in {key} in {HERE / 'labor.env'}")
    return value


@contextmanager
def sql_server(prefix):
    def quoted(key):
        return "{" + required(key).replace("}", "}}") + "}"

    fields = {"DRIVER": "SQL_DRIVER", "SERVER": prefix + "_SERVER",
              "DATABASE": prefix + "_DATABASE", "UID": prefix + "_USER",
              "PWD": prefix + "_PASSWORD"}
    connection = pyodbc.connect(";".join(k + "=" + quoted(v) for k, v in fields.items()))
    try:
        yield connection
    finally:
        connection.close()


def warehouse():
    host = required("DATABRICKS_HOST").removeprefix("https://").rstrip("/")
    return sql.connect(server_hostname=host,
                       http_path="/sql/1.0/warehouses/" + required("DATABRICKS_SQL_WAREHOUSE_ID"),
                       access_token=required("DATABRICKS_TOKEN"))


def roster_match(rows, operation):
    import json
    import os
    import subprocess

    # Pass explicit connection settings; Node does not load dotenv or inherit NODE_OPTIONS.
    env = {key: os.environ[key] for key in
           ("PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "HOME") if key in os.environ}
    for key in ("DATABRICKS_HOST", "DATABRICKS_TOKEN", "DATABRICKS_SQL_WAREHOUSE_ID",
                "DATABRICKS_LABOR_ROSTER_CATALOG", "DATABRICKS_LABOR_ROSTER_SCHEMA",
                "DATABRICKS_LABOR_ROSTER_TABLE"):
        env[key] = required(key)
    result = subprocess.run(["node", str(HERE / "labor_roster.mjs"), operation],
                            input=json.dumps(rows, default=str, allow_nan=False),
                            stdout=subprocess.PIPE, text=True, encoding="utf-8", env=env, check=True)
    return json.loads(result.stdout)


def sql_records(connection, query):
    cursor = connection.cursor()
    try:
        cursor.execute(query)
        names = [field[0] for field in cursor.description]
        return [dict(zip(names, row)) for row in cursor]
    finally:
        cursor.close()
