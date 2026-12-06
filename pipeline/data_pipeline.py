"""Build the atlas catalogue and tidy observations from official source data."""

from __future__ import annotations

import csv
import json
import math
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import pandas as pd
import requests

ROOT = Path(__file__).resolve().parents[1]
PIPELINE = Path(__file__).resolve().parent
INPUT = PIPELINE / "input"
OUT = ROOT / "public" / "data"
API = "https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data"
GISCO = "https://gisco-services.ec.europa.eu/distribution/v2"
TIMEOUT = 90
FIRST_YEAR = 2019
LAST_YEAR = 2025
CEER_YEARS = range(2019, 2025)
CEER_URL = "https://www.ceer.eu/publication/ceer-benchmarking-report-7-1-on-the-continuity-of-electricity-and-gas-supply/"
CEER_PDF_URL = "https://www.ceer.eu/wp-content/uploads/2026/11/GA205_05-1_Benchmark-report-on-the-quality-of-supply-FINAL.pdf"
COMPARABILITY_URL = "https://ceer.eu/wp-content/uploads/2024/04/C19-EQS-95-03b_CEER-note-on-comparability-of-continuity-indicators.pdf"
UNDP_URL = "https://hdr.undp.org/sites/default/files/2025_HDR/HDR25_Composite_indices_complete_time_series.csv"
COUNTRY_BOUNDARY_URL = f"{GISCO}/countries/geojson/CNTR_RG_01M_2024_4326.geojson"
NUTS2_BOUNDARY_URL = f"{GISCO}/nuts/geojson/NUTS_RG_01M_2024_4326_LEVL_2.geojson"
EUROSTAT_COPYRIGHT = "https://ec.europa.eu/eurostat/about-us/policies/copyright"
GISCO_TERMS = "https://ec.europa.eu/eurostat/web/gisco/geodata/reference-data/administrative-units-statistical-units"

CEER_SOURCE_TO_ID = {
    "saidi_planned": "saidi_planned",
    "saidi_unplanned_with_exceptional": "saidi_unplanned_incl_exceptional",
    "saidi_unplanned_without_exceptional": "saidi_unplanned_excl_exceptional",
    "saifi_planned": "saifi_planned",
    "saifi_unplanned_with_exceptional": "saifi_unplanned_incl_exceptional",
    "saifi_unplanned_without_exceptional": "saifi_unplanned_excl_exceptional",
}
CEER_IDS = tuple(CEER_SOURCE_TO_ID.values())
HEADLINE_IDS = {
    "saidi_unplanned_excl_exceptional",
    "saifi_unplanned_excl_exceptional",
}
BOUNDED_PERCENT_IDS = {
    "unemployment_rate_nuts2",
    "at_risk_of_poverty_or_social_exclusion_nuts2",
    "unable_to_keep_home_warm",
}
COUNTRY_ALIASES = {"GB": "UK", "XK": "KS"}
EUROPE_COUNTRY_CODES = {
    "AD", "AL", "AM", "AT", "AZ", "BA", "BE", "BG", "BY", "CH", "CY", "CZ",
    "DE", "DK", "EE", "EL", "ES", "FI", "FR", "GB", "GE", "HR", "HU", "IE",
    "IS", "IT", "LI", "LT", "LU", "LV", "MC", "MD", "ME", "MK", "MT", "NL",
    "NO", "PL", "PT", "RO", "RS", "RU", "SE", "SI", "SK", "SM", "TR", "UA",
    "UK", "VA", "XK",
}

INDICATOR_DEFINITIONS: list[dict[str, Any]] = [
    {
        "id": "saidi_unplanned_excl_exceptional",
        "label": "Unplanned outage duration (SAIDI), excluding exceptional events",
        "domain": "Reliability",
        "unit": "minutes per customer per year",
        "definition": "Average time without electricity after unplanned outages in a year; exceptional events are excluded.",
        "higher_is_better": False,
        "level": "country",
        "source": CEER_URL,
        "source_name": "CEER Benchmarking Report 7.1",
        "role": "outcome",
        "map_enabled": True,
    },
    {
        "id": "saifi_unplanned_excl_exceptional",
        "label": "Unplanned outage frequency (SAIFI), excluding exceptional events",
        "domain": "Reliability",
        "unit": "interruptions per customer per year",
        "definition": "Average number of unplanned outages per customer in a year; exceptional events are excluded.",
        "higher_is_better": False,
        "level": "country",
        "source": CEER_URL,
        "source_name": "CEER Benchmarking Report 7.1",
        "role": "outcome",
        "map_enabled": True,
    },
    {
        "id": "saidi_planned",
        "label": "Planned outage duration (SAIDI)",
        "domain": "Reliability",
        "unit": "minutes per customer per year",
        "definition": "Average time without electricity during planned outages; retained for comparison and download.",
        "higher_is_better": False,
        "level": "country",
        "source": CEER_URL,
        "source_name": "CEER Benchmarking Report 7.1",
        "role": "outcome",
        "map_enabled": False,
    },
    {
        "id": "saidi_unplanned_incl_exceptional",
        "label": "Unplanned outage duration (SAIDI), including exceptional events",
        "domain": "Reliability",
        "unit": "minutes per customer per year",
        "definition": "Average time without electricity after unplanned outages, including exceptional events.",
        "higher_is_better": False,
        "level": "country",
        "source": CEER_URL,
        "source_name": "CEER Benchmarking Report 7.1",
        "role": "outcome",
        "map_enabled": False,
    },
    {
        "id": "saifi_planned",
        "label": "Planned outage frequency (SAIFI)",
        "domain": "Reliability",
        "unit": "interruptions per customer per year",
        "definition": "Average number of planned outages per customer; retained for comparison and download.",
        "higher_is_better": False,
        "level": "country",
        "source": CEER_URL,
        "source_name": "CEER Benchmarking Report 7.1",
        "role": "outcome",
        "map_enabled": False,
    },
    {
        "id": "saifi_unplanned_incl_exceptional",
        "label": "Unplanned outage frequency (SAIFI), including exceptional events",
        "domain": "Reliability",
        "unit": "interruptions per customer per year",
        "definition": "Average number of unplanned outages per customer, including exceptional events.",
        "higher_is_better": False,
        "level": "country",
        "source": CEER_URL,
        "source_name": "CEER Benchmarking Report 7.1",
        "role": "outcome",
        "map_enabled": False,
    },
    {
        "id": "caidi",
        "label": "Average length of an outage (CAIDI)",
        "domain": "Reliability",
        "unit": "minutes per interruption",
        "definition": "Derived as SAIDI divided by SAIFI for the same country, year and excluding-exceptional series; not stored as an observation.",
        "higher_is_better": False,
        "level": "country",
        "source": CEER_URL,
        "source_name": "Derived from CEER Benchmarking Report 7.1",
        "role": "outcome",
        "map_enabled": False,
        "derived": True,
    },
    {
        "id": "saidi_exceptional_gap",
        "label": "Extra outage minutes reported during exceptional events",
        "domain": "Reliability",
        "unit": "minutes per customer per year",
        "definition": "Derived as SAIDI including exceptional events minus SAIDI excluding them for the same country and year; a reporting difference, not a direct measure of storm exposure.",
        "higher_is_better": False,
        "level": "country",
        "source": CEER_URL,
        "source_name": "Derived from CEER Benchmarking Report 7.1",
        "role": "explanatory",
        "map_enabled": False,
        "derived": True,
    },
    {
        "id": "renewable_share_gross_electricity_consumption",
        "label": "Renewable electricity share (gross consumption)",
        "domain": "Electricity system",
        "unit": "percent",
        "definition": "Share of renewable energy in gross electricity consumption (nrg_ind_ren, nrg_bal=REN_ELC), not the overall gross-final-energy share or net-generation share.",
        "higher_is_better": True,
        "level": "country",
        "source": "https://ec.europa.eu/eurostat/databrowser/view/nrg_ind_ren/default/table?lang=en",
        "source_name": "Eurostat nrg_ind_ren",
        "role": "explanatory",
        "map_enabled": True,
    },
    {
        "id": "net_electricity_imports_share",
        "label": "Net electricity imports (% of available supply)",
        "domain": "Electricity system",
        "unit": "percent of electricity available for final consumption",
        "definition": "(Imports − exports) / available for final consumption (AFC) × 100, from nrg_cb_e for electricity (E7000). Negative values indicate net exports.",
        "higher_is_better": None,
        "level": "country",
        "source": "https://ec.europa.eu/eurostat/databrowser/view/nrg_cb_e/default/table?lang=en",
        "source_name": "Eurostat nrg_cb_e",
        "role": "explanatory",
        "map_enabled": True,
        "derived": True,
        "stored": True,
    },
    {
        "id": "electricity_use_per_person",
        "label": "Electricity use per person",
        "domain": "Electricity system",
        "unit": "kWh per person per year",
        "definition": "Final electricity consumption (FC, nrg_cb_e) divided by the sum of NUTS 2 population estimates for the same year.",
        "higher_is_better": None,
        "level": "country",
        "source": "https://ec.europa.eu/eurostat/databrowser/view/nrg_cb_e/default/table?lang=en",
        "source_name": "Eurostat nrg_cb_e and demo_r_d2jan",
        "role": "explanatory",
        "map_enabled": True,
        "derived": True,
        "stored": True,
    },
    {
        "id": "household_electricity_price",
        "label": "Household electricity price",
        "domain": "Electricity system",
        "unit": "EUR per kWh",
        "definition": "Price for the 2,500–4,999 kWh annual consumption band, taxes included; the period is retained in the observation flag.",
        "higher_is_better": False,
        "level": "country",
        "source": "https://ec.europa.eu/eurostat/databrowser/view/nrg_pc_204/default/table?lang=en",
        "source_name": "Eurostat nrg_pc_204",
        "role": "explanatory",
        "map_enabled": True,
    },
    {
        "id": "gdp_per_capita_pps_nuts2",
        "label": "GDP per person (NUTS 2, PPS)",
        "domain": "Economy",
        "unit": "PPS per inhabitant",
        "definition": "Regional economic output per person, adjusted for differences in purchasing power (PPS).",
        "higher_is_better": True,
        "level": "nuts2",
        "source": "https://ec.europa.eu/eurostat/databrowser/view/nama_10r_2gdp/default/table?lang=en",
        "source_name": "Eurostat nama_10r_2gdp",
        "role": "explanatory",
        "map_enabled": True,
    },
    {
        "id": "unemployment_rate_nuts2",
        "label": "Unemployment rate (NUTS 2)",
        "domain": "Economy",
        "unit": "percent of labour force aged 15–74",
        "definition": "Annual unemployment rate for all sexes, ages 15–74 and all education levels, NUTS 2 (tgs00010).",
        "higher_is_better": False,
        "level": "nuts2",
        "source": "https://ec.europa.eu/eurostat/databrowser/view/tgs00010/default/table?lang=en",
        "source_name": "Eurostat tgs00010",
        "role": "explanatory",
        "map_enabled": True,
    },
    {
        "id": "life_expectancy_at_birth_nuts2",
        "label": "Life expectancy at birth",
        "domain": "Quality of life",
        "unit": "years",
        "definition": "Life expectancy at birth for total sex (T) and age class under one year (Y_LT1), NUTS 2 (demo_r_mlifexp).",
        "higher_is_better": True,
        "level": "nuts2",
        "source": "https://ec.europa.eu/eurostat/databrowser/view/demo_r_mlifexp/default/table?lang=en",
        "source_name": "Eurostat demo_r_mlifexp",
        "role": "explanatory",
        "map_enabled": True,
    },
    {
        "id": "at_risk_of_poverty_or_social_exclusion_nuts2",
        "label": "People at risk of poverty or social exclusion",
        "domain": "Quality of life",
        "unit": "percent of population",
        "definition": "People at risk of poverty or social exclusion as a share of the population, NUTS 2 (ilc_peps11n).",
        "higher_is_better": False,
        "level": "nuts2",
        "source": "https://ec.europa.eu/eurostat/databrowser/view/ilc_peps11n/default/table?lang=en",
        "source_name": "Eurostat ilc_peps11n",
        "role": "explanatory",
        "map_enabled": True,
    },
    {
        "id": "unable_to_keep_home_warm",
        "label": "People unable to keep home warm",
        "domain": "Quality of life",
        "unit": "percent of population",
        "definition": "Country-level EU-SILC measure of inability to keep the home adequately warm (ilc_mdes01).",
        "higher_is_better": False,
        "level": "country",
        "source": "https://ec.europa.eu/eurostat/databrowser/view/ilc_mdes01/default/table?lang=en",
        "source_name": "Eurostat ilc_mdes01",
        "role": "explanatory",
        "map_enabled": True,
    },
    {
        "id": "population_nuts2",
        "label": "Population (NUTS 2)",
        "domain": "Context",
        "unit": "persons",
        "definition": "Total population by NUTS 2 region, used as a control and as the weight for country comparison means (demo_r_d2jan).",
        "higher_is_better": None,
        "level": "nuts2",
        "source": "https://ec.europa.eu/eurostat/databrowser/view/demo_r_d2jan/default/table?lang=en",
        "source_name": "Eurostat demo_r_d2jan",
        "role": "control",
        "map_enabled": True,
    },
    {
        "id": "human_development_index",
        "label": "Human Development Index",
        "domain": "Quality of life",
        "unit": "index (0–1)",
        "definition": "Country-level UNDP HDI for overview only. Excluded from correlations and models because income and life expectancy are components of the index.",
        "higher_is_better": True,
        "level": "country",
        "source": UNDP_URL,
        "source_name": "UNDP Human Development Reports",
        "role": "control",
        "map_enabled": False,
        "overview_only": True,
    },
]

COUNTRY_SERIES = {
    "unable_to_keep_home_warm": {
        "dataset": "ilc_mdes01",
        "unit": "percent of population",
        "url": "https://ec.europa.eu/eurostat/databrowser/view/ilc_mdes01/default/table?lang=en",
        "params": {"freq": "A", "hhcomp": "TOTAL", "rskpovth": "TOTAL", "unit": "PC"},
    },
    "renewable_share_gross_electricity_consumption": {
        "dataset": "nrg_ind_ren",
        "unit": "percent",
        "url": "https://ec.europa.eu/eurostat/databrowser/view/nrg_ind_ren/default/table?lang=en",
        "params": {"freq": "A", "nrg_bal": "REN_ELC", "unit": "PC"},
    },
}
REGIONAL_SERIES = {
    "gdp_per_capita_pps_nuts2": {
        "dataset": "nama_10r_2gdp",
        "unit": "PPS per inhabitant",
        "url": "https://ec.europa.eu/eurostat/databrowser/view/nama_10r_2gdp/default/table?lang=en",
        "params": {"freq": "A", "unit": "PPS_EU27_2020_HAB"},
    },
    "unemployment_rate_nuts2": {
        "dataset": "tgs00010",
        "unit": "percent of labour force aged 15–74",
        "url": "https://ec.europa.eu/eurostat/databrowser/view/tgs00010/default/table?lang=en",
        "params": {"freq": "A", "isced11": "TOTAL", "sex": "T", "age": "Y15-74", "unit": "PC"},
    },
    "life_expectancy_at_birth_nuts2": {
        "dataset": "demo_r_mlifexp",
        "unit": "years",
        "url": "https://ec.europa.eu/eurostat/databrowser/view/demo_r_mlifexp/default/table?lang=en",
        "params": {"freq": "A", "sex": "T", "unit": "YR", "age": "Y_LT1"},
    },
    "at_risk_of_poverty_or_social_exclusion_nuts2": {
        "dataset": "ilc_peps11n",
        "unit": "percent of population",
        "url": "https://ec.europa.eu/eurostat/databrowser/view/ilc_peps11n/default/table?lang=en",
        "params": {"freq": "A", "unit": "PC"},
    },
    "population_nuts2": {
        "dataset": "demo_r_d2jan",
        "unit": "persons",
        "url": "https://ec.europa.eu/eurostat/databrowser/view/demo_r_d2jan/default/table?lang=en",
        "params": {"freq": "A", "unit": "NR", "sex": "T", "age": "TOTAL"},
    },
}

EUROSTAT_API_GUIDE = "https://ec.europa.eu/eurostat/web/user-guides/data-browser/api-data-access/api-getting-started"
EUROSTAT_API_MIGRATION_GUIDE = "https://ec.europa.eu/eurostat/web/user-guides/data-browser/api-data-access/api-migrating/json"
ELECTRICITY_STATISTICS = "https://ec.europa.eu/eurostat/statistics-explained/index.php?title=Electricity_and_heat_statistics"
RENEWABLES_STATISTICS = "https://ec.europa.eu/eurostat/statistics-explained/index.php?title=Renewable_energy_statistics"


def fetch_json(url: str, *, params: dict[str, str] | None = None) -> dict[str, Any]:
    try:
        response = requests.get(url, params=params, timeout=TIMEOUT)
        response.raise_for_status()
        payload = response.json()
    except (requests.RequestException, ValueError) as error:
        raise RuntimeError(f"Unable to fetch {response_url(url, params)}: {error}") from error
    if not isinstance(payload, dict):
        raise RuntimeError(f"Unexpected response schema from {response_url(url, params)}")
    return payload


def response_url(url: str, params: dict[str, str] | None) -> str:
    return f"{url}?{urlencode(params or {})}" if params else url


def jsonstat_rows(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """Decode JSON-stat 2.0 observations into dimension coordinates."""
    dimensions = payload.get("dimension")
    sizes = payload.get("size")
    dim_ids = payload.get("id")
    raw_values = payload.get("value")
    if not isinstance(dimensions, dict) or not isinstance(sizes, list) or not isinstance(dim_ids, list):
        raise RuntimeError("Eurostat returned data without JSON-stat dimension metadata.")
    if isinstance(raw_values, dict):
        observations = {int(key): value for key, value in raw_values.items()}
    elif isinstance(raw_values, list):
        observations = {i: value for i, value in enumerate(raw_values) if value is not None}
    else:
        raise RuntimeError("Eurostat response contains no observation values.")

    categories: list[list[str]] = []
    for dim_id in dim_ids:
        category = dimensions[dim_id]["category"]
        keys = sorted(category["index"], key=category["index"].get)
        categories.append(keys)

    rows: list[dict[str, Any]] = []
    for flat_index, value in observations.items():
        remainder = flat_index
        coordinates: list[str] = []
        for dimension_index in range(len(sizes) - 1, -1, -1):
            position = remainder % sizes[dimension_index]
            remainder //= sizes[dimension_index]
            coordinates.insert(0, categories[dimension_index][position])
        rows.append({**dict(zip(dim_ids, coordinates)), "value": value})
    return rows


def jsonstat_row_status(payload: dict[str, Any], row: dict[str, Any]) -> str:
    dim_ids = payload["id"]
    sizes = payload["size"]
    dimensions = payload["dimension"]
    flat_index = 0
    for dimension_index, dim_id in enumerate(dim_ids):
        category_index = dimensions[dim_id]["category"]["index"]
        flat_index = flat_index * sizes[dimension_index] + category_index[row[dim_id]]
    statuses = payload.get("status")
    if isinstance(statuses, dict):
        return str(statuses.get(str(flat_index), ""))
    if isinstance(statuses, list) and flat_index < len(statuses):
        return str(statuses[flat_index] or "")
    return ""


def fetch_series(
    dataset: str,
    params: dict[str, str],
    *,
    level: str,
    indicator_id: str,
    unit: str,
    start_year: int = FIRST_YEAR,
    end_year: int = LAST_YEAR,
) -> list[dict[str, Any]]:
    query = {
        **params,
        "geoLevel": "nuts2" if level == "nuts2" else "country",
        "sinceTimePeriod": str(start_year),
        "untilTimePeriod": str(end_year),
        "lang": "en",
    }
    payload = fetch_json(f"{API}/{dataset}", params=query)
    if "geo" not in payload.get("id", []) or "time" not in payload.get("id", []):
        raise RuntimeError(f"Eurostat dataset {dataset} is missing expected geo/time dimensions.")
    rows: list[dict[str, Any]] = []
    for raw in jsonstat_rows(payload):
        entity_id = str(raw["geo"])
        if level == "nuts2" and (len(entity_id) != 4 or not entity_id[:2].isalpha()):
            continue
        if level == "country" and (len(entity_id) != 2 or not entity_id.isalpha()):
            continue
        period = str(raw["time"])
        try:
            year = int(period[:4])
            value = float(raw["value"])
        except (TypeError, ValueError):
            continue
        if not start_year <= year <= end_year or not math.isfinite(value):
            continue
        flag = jsonstat_row_status(payload, raw)
        if year == 2025 and dataset in {"nrg_cb_e", "nrg_ind_ren"}:
            flag = merge_flags(flag, "preliminary")
        rows.append({
            "entity_id": COUNTRY_ALIASES.get(entity_id, entity_id),
            "level": level,
            "indicator_id": indicator_id,
            "year": year,
            "value": value,
            "unit": unit,
            "flag": merge_flags(flag, f"period={period}") if not period.isdigit() else flag,
        })
    return rows


def latest_by_geo(payload: dict[str, Any], dataset: str) -> dict[str, tuple[float, int, str, str]]:
    rows = jsonstat_rows(payload)
    if "geo" not in payload.get("id", []) or "time" not in payload.get("id", []):
        raise RuntimeError(f"Eurostat dataset {dataset} is missing expected geo/time dimensions.")
    latest: dict[str, tuple[str, float, str]] = {}
    for row in rows:
        try:
            value = float(row["value"])
        except (TypeError, ValueError):
            continue
        if not math.isfinite(value):
            continue
        period = str(row["time"])
        geo = COUNTRY_ALIASES.get(str(row["geo"]), str(row["geo"]))
        prior = latest.get(geo)
        if prior is None or period > prior[0]:
            latest[geo] = (period, value, jsonstat_row_status(payload, row))
    return {
        geo: (value, int(period[:4]), status, period)
        for geo, (period, value, status) in latest.items()
    }


def fetch_latest_country_series(
    dataset: str, params: dict[str, str], *, indicator_id: str, unit: str
) -> list[dict[str, Any]]:
    query = {**params, "geoLevel": "country", "lang": "en"}
    payload = fetch_json(f"{API}/{dataset}", params=query)
    latest = latest_by_geo(payload, dataset)
    return [
        {
            "entity_id": geo,
            "level": "country",
            "indicator_id": indicator_id,
            "year": year,
            "value": value,
            "unit": unit,
            "flag": merge_flags(status, f"period={period}") if not period.isdigit() else status,
        }
        for geo, (value, year, status, period) in sorted(latest.items())
        if len(geo) == 2 and geo.isalpha()
    ]


def merge_flags(*flags: str) -> str:
    parts: list[str] = []
    for flag in flags:
        for part in str(flag or "").split(";"):
            part = part.strip()
            if part and part not in parts:
                parts.append(part)
    return ";".join(parts)


def read_reliability_table() -> list[dict[str, Any]]:
    path = INPUT / "reliability.csv"
    if not path.exists():
        raise RuntimeError(f"Required CEER table is missing: {path}")
    required = {
        "country", "country_code", "indicator", "year", "value", "unit",
        "includes_exceptional_events", "voltage_levels_note", "source_page",
        "source_url", "retrieved_on", "verification", "coverage_status",
        "default_series", "regulator_checked",
    }
    frame = pd.read_csv(path, dtype={"country_code": str})
    missing_columns = required - set(frame.columns)
    if missing_columns:
        raise RuntimeError(f"{path} is missing required columns: {', '.join(sorted(missing_columns))}")
    observations: list[dict[str, Any]] = []
    seen: set[tuple[str, str, int]] = set()
    for row in frame.to_dict(orient="records"):
        code = str(row["country_code"]).strip()
        source_indicator = str(row["indicator"]).strip()
        if source_indicator not in CEER_SOURCE_TO_ID:
            raise RuntimeError(f"{path} contains an unsupported CEER indicator: {source_indicator}.")
        if pd.isna(row["year"]) or int(row["year"]) not in CEER_YEARS:
            raise RuntimeError(f"{path}: invalid CEER year for {code} {source_indicator}.")
        year = int(row["year"])
        key = (code, source_indicator, year)
        if key in seen:
            raise RuntimeError(f"{path} contains duplicate rows for {code} {source_indicator} in {year}.")
        seen.add(key)
        status = str(row["coverage_status"]).strip()
        if status not in {"value", "missing", "different-definition"}:
            raise RuntimeError(f"{path}: invalid coverage_status for {code} {source_indicator} {year}.")
        value = None if pd.isna(row["value"]) or str(row["value"]).strip() == "" else float(row["value"])
        if value is not None and (not math.isfinite(value) or value < 0):
            raise RuntimeError(f"{path}: {source_indicator} cannot be negative or non-finite ({code}, {year}).")
        if status == "missing" and value is not None:
            raise RuntimeError(f"{path}: missing observation has a value ({code}, {source_indicator}, {year}).")
        if status != "missing" and value is None:
            raise RuntimeError(f"{path}: published observation has no value ({code}, {source_indicator}, {year}).")
        default_series = str(row["default_series"]).casefold() == "true"
        if default_series != (status == "value"):
            raise RuntimeError(f"{path}: default-series flag conflicts with coverage status ({code}, {source_indicator}, {year}).")
        source_url = str(row["source_url"])
        if not source_url.startswith(("https://", "http://")):
            raise RuntimeError(f"{path}: each reliability observation needs its source_url.")
        if source_indicator.startswith("saidi") and value is not None:
            year_minutes = (366 if pd.Timestamp(year=year, month=12, day=31).is_leap_year else 365) * 24 * 60
            if value > year_minutes:
                raise RuntimeError(f"{path}: SAIDI exceeds the minutes in {year} ({code}).")
        observations.append({
            **row,
            "country_code": code,
            "geo": COUNTRY_ALIASES.get(code, code),
            "source_indicator": source_indicator,
            "indicator_id": CEER_SOURCE_TO_ID[source_indicator],
            "year": year,
            "value": value,
            "coverage_status": status,
            "default_series": default_series,
        })
    expected_cells = len({row["country_code"] for row in observations}) * len(CEER_SOURCE_TO_ID) * len(CEER_YEARS)
    if len(observations) != expected_cells:
        raise RuntimeError(f"{path} has {len(observations)} CEER rows; expected a complete {expected_cells}-cell coverage grid.")
    return observations


def build_ceer_observations(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    output = []
    for row in rows:
        status = row["coverage_status"]
        exceptional = row.get("includes_exceptional_events")
        parts = [status, f"verification={row['verification']}"]
        if not pd.isna(row.get("source_page")):
            parts.append(f"source-page={int(row['source_page'])}")
        if not pd.isna(exceptional) and str(exceptional).strip():
            parts.append(f"includes-exceptional-events={str(exceptional).lower()}")
        if not pd.isna(row.get("voltage_levels_note")) and str(row["voltage_levels_note"]).strip():
            parts.append("coverage-note=" + str(row["voltage_levels_note"]).strip().replace(";", ","))
        output.append({
            "entity_id": row["geo"],
            "level": "country",
            "indicator_id": row["indicator_id"],
            "year": row["year"],
            "value": row["value"],
            "unit": str(row["unit"]).strip(),
            "flag": ";".join(parts),
        })
    return output


def build_coverage(rows: list[dict[str, Any]], retrieved_at: str) -> dict[str, Any]:
    countries: dict[str, dict[str, Any]] = {}
    summaries = {
        indicator_id: {
            "nValue": 0,
            "nMissing": 0,
            "nDifferentDefinition": 0,
            "nDefaultSeries": 0,
            "nHumanChecked": 0,
            "nCountriesWithDefaultValues": 0,
        }
        for indicator_id in CEER_IDS
    }
    indexed = {(row["geo"], row["indicator_id"], row["year"]): row for row in rows}
    for row in rows:
        geo = row["geo"]
        countries.setdefault(geo, {
            "geo": geo,
            "countryCode": row["country_code"],
            "country": "United Kingdom" if geo == "UK" else str(row["country"]),
            "indicators": {},
        })
    for country in countries.values():
        for indicator_id in CEER_IDS:
            source_id = next(key for key, value in CEER_SOURCE_TO_ID.items() if value == indicator_id)
            by_year: dict[str, str] = {}
            counts = {"nValue": 0, "nMissing": 0, "nDifferentDefinition": 0, "nDefaultSeries": 0}
            for year in CEER_YEARS:
                row = indexed.get((country["geo"], indicator_id, year))
                status = row["coverage_status"] if row else "missing"
                by_year[str(year)] = status
                key = {
                    "value": "nValue",
                    "missing": "nMissing",
                    "different-definition": "nDifferentDefinition",
                }[status]
                counts[key] += 1
                if row and row["default_series"]:
                    counts["nDefaultSeries"] += 1
                if row and row["verification"] == "human-checked" and row["value"] is not None:
                    summaries[indicator_id]["nHumanChecked"] += 1
            summary = summaries[indicator_id]
            summary["nValue"] += counts["nValue"]
            summary["nMissing"] += counts["nMissing"]
            summary["nDifferentDefinition"] += counts["nDifferentDefinition"]
            summary["nDefaultSeries"] += counts["nDefaultSeries"]
            if counts["nDefaultSeries"]:
                summary["nCountriesWithDefaultValues"] += 1
            country["indicators"][indicator_id] = {**counts, "byYear": by_year}
    for indicator_id, summary in summaries.items():
        summary["source_indicator"] = next(key for key, value in CEER_SOURCE_TO_ID.items() if value == indicator_id)
    return {
        "retrievedAt": retrieved_at,
        "years": list(CEER_YEARS),
        "indicators": summaries,
        "countries": sorted(countries.values(), key=lambda item: item["country"]),
    }


def fetch_hdi() -> tuple[list[dict[str, Any]], str]:
    path = INPUT / "UNDP-HDR25-Composite-indices-complete-time-series.csv"
    try:
        response = requests.get(UNDP_URL, timeout=TIMEOUT)
        response.raise_for_status()
    except requests.RequestException as error:
        raise RuntimeError(f"Unable to fetch official UNDP HDI data from {UNDP_URL}: {error}") from error
    content = response.content
    if not content.startswith(b"iso3,country,"):
        raise RuntimeError("UNDP HDI download does not have the expected CSV schema.")
    INPUT.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    retrieved_at = datetime.now(timezone.utc).isoformat()
    frame = pd.read_csv(path, usecols=["iso3", "hdi_2023"], dtype={"iso3": str})
    iso3_to_geo = {
        "AND": "AD", "ALB": "AL", "ARM": "AM", "AUT": "AT", "AZE": "AZ",
        "BIH": "BA", "BEL": "BE", "BGR": "BG", "BLR": "BY", "CHE": "CH",
        "CYP": "CY", "CZE": "CZ", "DEU": "DE", "DNK": "DK", "EST": "EE",
        "GRC": "EL", "ESP": "ES", "FIN": "FI", "FRA": "FR", "GEO": "GE",
        "GBR": "UK", "HRV": "HR", "HUN": "HU", "IRL": "IE", "ISL": "IS",
        "ITA": "IT", "LIE": "LI", "LTU": "LT", "LUX": "LU", "LVA": "LV",
        "MCO": "MC", "MDA": "MD", "MNE": "ME", "MKD": "MK", "MLT": "MT",
        "NLD": "NL", "NOR": "NO", "POL": "PL", "PRT": "PT", "ROU": "RO",
        "SRB": "RS", "RUS": "RU", "SWE": "SE", "SVN": "SI", "SVK": "SK",
        "SMR": "SM", "TUR": "TR", "UKR": "UA",         "XKX": "KS", "VAT": "VA",
    }
    output = []
    for row in frame.to_dict(orient="records"):
        geo = iso3_to_geo.get(str(row["iso3"]).strip())
        if geo is None or pd.isna(row["hdi_2023"]):
            continue
        value = float(row["hdi_2023"])
        if not math.isfinite(value) or not 0 <= value <= 1:
            raise RuntimeError(f"UNDP returned an out-of-range HDI value for {row['iso3']}.")
        output.append({
            "entity_id": geo,
            "level": "country",
            "indicator_id": "human_development_index",
            "year": 2023,
            "value": value,
            "unit": "index (0–1)",
            "flag": "overview-only",
        })
    return output, retrieved_at


def fetch_latest_price() -> list[dict[str, Any]]:
    params = {
        "freq": "S",
        "siec": "E7000",
        "nrg_cons": "KWH2500-4999",
        "unit": "KWH",
        "tax": "I_TAX",
        "currency": "EUR",
        "lang": "en",
        "geoLevel": "country",
    }
    payload = fetch_json(f"{API}/nrg_pc_204", params=params)
    return [
        {
            "entity_id": geo,
            "level": "country",
            "indicator_id": "household_electricity_price",
            "year": year,
            "value": value,
            "unit": "EUR per kWh",
            "flag": merge_flags(status, f"period={period}") if not period.isdigit() else status,
        }
        for geo, (value, year, status, period) in sorted(latest_by_geo(payload, "nrg_pc_204").items())
        if len(geo) == 2 and geo.isalpha()
    ]


def fetch_electricity_balances() -> dict[str, list[dict[str, Any]]]:
    params = {
        "freq": "A",
        "siec": "E7000",
        "unit": "GWH",
    }
    balances = ("IMP", "EXP", "AFC", "FC")
    return {
        balance: fetch_series(
            "nrg_cb_e",
            {**params, "nrg_bal": balance},
            level="country",
            indicator_id=f"_balance_{balance}",
            unit="GWh",
        )
        for balance in balances
    }


def derive_electricity_indicators(
    balances: dict[str, list[dict[str, Any]]],
    population_country: dict[tuple[str, int], tuple[float, str]],
) -> list[dict[str, Any]]:
    index = {
        (row["entity_id"], row["year"]): row
        for rows in balances.values()
        for row in rows
    }
    keys = sorted({(row["entity_id"], row["year"]) for rows in balances.values() for row in rows})
    result: list[dict[str, Any]] = []
    for geo, year in keys:
        imports = index.get((geo, year))
        get_balance = {
            balance: next(
                (row for row in balances[balance] if row["entity_id"] == geo and row["year"] == year),
                None,
            )
            for balance in ("IMP", "EXP", "AFC", "FC")
        }
        imp, exp, available, final = (get_balance[key] for key in ("IMP", "EXP", "AFC", "FC"))
        input_flags = merge_flags(*(row["flag"] for row in get_balance.values() if row))
        if imp and exp and available and available["value"] > 0:
            result.append({
                "entity_id": geo,
                "level": "country",
                "indicator_id": "net_electricity_imports_share",
                "year": year,
                "value": (imp["value"] - exp["value"]) / available["value"] * 100,
                "unit": "percent of electricity available for final consumption",
                "flag": merge_flags("derived;inputs=IMP,EXP,AFC", input_flags),
            })
        population = population_country.get((geo, year))
        if final and population and population[0] > 0:
            result.append({
                "entity_id": geo,
                "level": "country",
                "indicator_id": "electricity_use_per_person",
                "year": year,
                "value": final["value"] * 1_000_000 / population[0],
                "unit": "kWh per person per year",
                "flag": merge_flags("derived;input=FC", population[1], final["flag"]),
            })
    return result


def country_for_region(region_id: str) -> str:
    return COUNTRY_ALIASES.get(region_id[:2], region_id[:2])


def aggregate_nuts2_to_country(
    regional_rows: list[dict[str, Any]],
    region_features: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[tuple[str, int], tuple[float, str]]]:
    region_country = {
        str(feature["properties"]["NUTS_ID"]): country_for_region(str(feature["properties"]["NUTS_ID"]))
        for feature in region_features
        if feature.get("properties", {}).get("NUTS_ID")
    }
    region_ids_by_country: dict[str, set[str]] = defaultdict(set)
    for region_id, geo in region_country.items():
        region_ids_by_country[geo].add(region_id)
    population_by_region_year = {
        (row["entity_id"], row["year"]): row
        for row in regional_rows
        if row["indicator_id"] == "population_nuts2" and row["value"] is not None
    }
    population_country: dict[tuple[str, int], tuple[float, str]] = {}
    for country, region_ids in region_ids_by_country.items():
        years = {year for region_id, year in population_by_region_year if region_id in region_ids}
        for year in years:
            present = [population_by_region_year[(region_id, year)] for region_id in region_ids if (region_id, year) in population_by_region_year]
            if not present:
                continue
            total = sum(float(row["value"]) for row in present)
            flag = "derived;sum-of-nuts2-population"
            if len(present) != len(region_ids):
                flag = merge_flags(flag, f"partial-regional-population={len(present)}/{len(region_ids)}")
            population_country[(country, year)] = (total, flag)

    grouped: dict[tuple[str, str, int], list[dict[str, Any]]] = defaultdict(list)
    for row in regional_rows:
        if row["indicator_id"] == "population_nuts2" or row["value"] is None:
            continue
        geo = row["entity_id"]
        if geo not in region_country:
            continue
        grouped[(region_country[geo], row["indicator_id"], row["year"])].append(row)

    aggregates: list[dict[str, Any]] = []
    for (country, indicator_id, year), values in sorted(grouped.items()):
        weighted = [
            (row, population_by_region_year.get((row["entity_id"], year)))
            for row in values
        ]
        weighted = [(row, pop) for row, pop in weighted if pop and pop["value"] > 0]
        if not weighted:
            continue
        weight_total = sum(float(pop["value"]) for _, pop in weighted)
        mean = sum(float(row["value"]) * float(pop["value"]) for row, pop in weighted) / weight_total
        expected_regions = region_ids_by_country[country]
        covered = {row["entity_id"] for row, _ in weighted}
        all_country_population = population_country.get((country, year))
        population_share = (
            100 * weight_total / all_country_population[0]
            if all_country_population and all_country_population[0] > 0
            else 0
        )
        flag = merge_flags(
            "derived;population-weighted-mean",
            f"regions={len(covered)}/{len(expected_regions)}",
            f"population-coverage={population_share:.1f}%",
        )
        aggregates.append({
            "entity_id": country,
            "level": "country",
            "indicator_id": indicator_id,
            "year": year,
            "value": mean,
            "unit": values[0]["unit"],
            "flag": flag,
        })
    for (country, year), (population, flag) in sorted(population_country.items()):
        aggregates.append({
            "entity_id": country,
            "level": "country",
            "indicator_id": "population_nuts2",
            "year": year,
            "value": population,
            "unit": "persons",
            "flag": flag,
        })
    return aggregates, population_country


def build_ceer_coverage_summary(rows: list[dict[str, Any]]) -> dict[str, Any]:
    coverage = build_coverage(rows, datetime.now(timezone.utc).isoformat())
    return coverage


def build_catalogue(observations: list[dict[str, Any]]) -> list[dict[str, Any]]:
    latest: dict[str, int] = {}
    for row in observations:
        if row["value"] is not None and "different-definition" not in row["flag"]:
            latest[row["indicator_id"]] = max(latest.get(row["indicator_id"], 0), int(row["year"]))
    by_id = {definition["id"]: dict(definition) for definition in INDICATOR_DEFINITIONS}
    for entry in by_id.values():
        entry["latest_year"] = latest.get(entry["id"])
        entry["comparison_window"] = [2022, 2024] if entry["id"] in HEADLINE_IDS else None
    for derived_id in ("caidi", "saidi_exceptional_gap"):
        entry = by_id[derived_id]
        left_id, right_id = (
            ("saidi_unplanned_excl_exceptional", "saifi_unplanned_excl_exceptional")
            if derived_id == "caidi"
            else ("saidi_unplanned_incl_exceptional", "saidi_unplanned_excl_exceptional")
        )
        left = {(row["entity_id"], row["year"]): row for row in observations if row["indicator_id"] == left_id and row["value"] is not None and "different-definition" not in row["flag"]}
        right = {(row["entity_id"], row["year"]): row for row in observations if row["indicator_id"] == right_id and row["value"] is not None and "different-definition" not in row["flag"]}
        years = [year for (_, year) in left.keys() & right.keys()]
        entry["latest_year"] = max(years) if years else None
    return list(by_id.values())


def validate_observations(observations: list[dict[str, Any]]) -> None:
    required = {"entity_id", "level", "indicator_id", "year", "value", "unit", "flag"}
    seen: set[tuple[str, str, str, int]] = set()
    allowed_ids = {
        entry["id"] for entry in INDICATOR_DEFINITIONS
        if not entry.get("derived") or entry.get("stored")
    }
    for row in observations:
        if set(row) != required:
            raise RuntimeError("A tidy observation does not match the seven-column schema.")
        if row["level"] not in {"country", "nuts2"}:
            raise RuntimeError(f"Invalid observation level: {row['level']}.")
        if row["indicator_id"] not in allowed_ids:
            raise RuntimeError(f"Unknown stored indicator id: {row['indicator_id']}.")
        if not row["entity_id"] or not isinstance(row["year"], int) or not 1900 <= row["year"] <= datetime.now().year:
            raise RuntimeError("Observation has an invalid entity_id or year.")
        key = (row["entity_id"], row["level"], row["indicator_id"], row["year"])
        if key in seen:
            raise RuntimeError(f"Duplicate observation: {key}.")
        seen.add(key)
        if row["value"] is not None and (not isinstance(row["value"], (int, float)) or not math.isfinite(row["value"])):
            raise RuntimeError(f"Observation has an invalid numeric value: {key}.")
        if row["value"] is None and not row["flag"].startswith(("missing", "different-definition")):
            raise RuntimeError(f"Missing observation has no explicit coverage flag: {key}.")
        if row["indicator_id"] in BOUNDED_PERCENT_IDS and row["value"] is not None and not 0 <= row["value"] <= 100:
            raise RuntimeError(f"Percentage is out of range: {key}.")


def download_geojson(url: str) -> dict[str, Any]:
    payload = fetch_json(url)
    if payload.get("type") != "FeatureCollection" or not isinstance(payload.get("features"), list):
        raise RuntimeError(f"GISCO boundary download did not return a FeatureCollection: {url}")
    return payload


def _entity_names(country_geojson: dict[str, Any], nuts2_geojson: dict[str, Any], ceer_rows: list[dict[str, Any]]) -> list[dict[str, str]]:
    names: dict[tuple[str, str], str] = {}
    for feature in country_geojson["features"]:
        props = feature.get("properties", {})
        entity_id = props.get("CNTR_ID")
        name = props.get("NAME_ENGL") or props.get("CNTR_NAME")
        if entity_id and name:
            names[(COUNTRY_ALIASES.get(str(entity_id), str(entity_id)), "country")] = str(name)
    for feature in nuts2_geojson["features"]:
        props = feature.get("properties", {})
        entity_id = props.get("NUTS_ID")
        name = props.get("NAME_LATN") or props.get("NUTS_NAME")
        if entity_id and name:
            names[(str(entity_id), "nuts2")] = str(name)
    for row in ceer_rows:
        names.setdefault((row["geo"], "country"), "United Kingdom" if row["geo"] == "UK" else str(row["country"]))
    return [
        {"entity_id": entity_id, "level": level, "name": name}
        for (entity_id, level), name in sorted(names.items())
    ]


def _coverage_summary(
    observations: list[dict[str, Any]],
    catalogue: list[dict[str, Any]],
    countries: set[str],
    regions: set[str],
    ceer_countries: set[str],
) -> dict[str, Any]:
    counts: dict[str, dict[str, Any]] = {}
    for indicator in catalogue:
        indicator_id = indicator["id"]
        if indicator.get("derived") and not indicator.get("stored"):
            continue
        level = indicator["level"]
        expected_entities = (
            ceer_countries if indicator_id in CEER_IDS
            else countries if level == "country"
            else regions
        )
        if indicator_id == "household_electricity_price":
            all_years = {
                row["year"] for row in observations
                if row["indicator_id"] == indicator_id and row["value"] is not None
            }
        elif indicator_id == "human_development_index":
            all_years = {2023}
        elif indicator_id in CEER_IDS:
            all_years = set(CEER_YEARS)
        else:
            all_years = set(range(FIRST_YEAR, LAST_YEAR + 1))
        observations_for_id = [
            row for row in observations
            if row["indicator_id"] == indicator_id and row["level"] == level and row["year"] in all_years
        ]
        values = [row for row in observations_for_id if row["value"] is not None and "different-definition" not in row["flag"]]
        different_definition = [
            row for row in observations_for_id
            if row["value"] is not None and "different-definition" in row["flag"]
        ]
        n_expected = len(expected_entities) * len(all_years)
        n_reported = len({(row["entity_id"], row["year"]) for row in values})
        n_different = len({(row["entity_id"], row["year"]) for row in different_definition})
        counts[indicator_id] = {
            "level": level,
            "nEntitiesExpected": len(expected_entities),
            "nExpected": n_expected,
            "nValue": n_reported,
            "nDifferentDefinition": n_different,
            "nMissing": max(0, n_expected - n_reported - n_different),
            "latestYear": max((row["year"] for row in values), default=None),
        }
    return counts


def build() -> dict[str, Any]:
    OUT.mkdir(parents=True, exist_ok=True)
    retrieved_at = datetime.now(timezone.utc).isoformat()
    ceer_rows = read_reliability_table()
    country_geojson = download_geojson(COUNTRY_BOUNDARY_URL)
    nuts2_geojson = download_geojson(NUTS2_BOUNDARY_URL)
    country_codes = {
        COUNTRY_ALIASES.get(str(feature.get("properties", {}).get("CNTR_ID", "")),
                            str(feature.get("properties", {}).get("CNTR_ID", "")))
        for feature in country_geojson["features"]
        if feature.get("properties", {}).get("CNTR_ID")
        and str(feature.get("properties", {}).get("CNTR_ID", "")) in EUROPE_COUNTRY_CODES
    }
    country_codes.update(row["geo"] for row in ceer_rows)
    region_features = [
        feature for feature in nuts2_geojson["features"]
        if feature.get("properties", {}).get("NUTS_ID")
    ]
    region_codes = {str(feature["properties"]["NUTS_ID"]) for feature in region_features}

    observations = build_ceer_observations(ceer_rows)
    for indicator_id, definition in COUNTRY_SERIES.items():
        observations.extend(fetch_series(
            definition["dataset"], definition["params"], level="country",
            indicator_id=indicator_id, unit=definition["unit"],
        ))
    for indicator_id, definition in REGIONAL_SERIES.items():
        observations.extend(fetch_series(
            definition["dataset"], definition["params"], level="nuts2",
            indicator_id=indicator_id, unit=definition["unit"],
        ))
    observations.extend(fetch_latest_country_series(
        "nrg_pc_204",
        {
            "freq": "S", "siec": "E7000", "nrg_cons": "KWH2500-4999",
            "unit": "KWH", "tax": "I_TAX", "currency": "EUR",
        },
        indicator_id="household_electricity_price",
        unit="EUR per kWh",
    ))
    hdi_rows, hdi_retrieved_at = fetch_hdi()
    observations.extend(hdi_rows)

    regional_rows = [
        row for row in observations
        if row["level"] == "nuts2" and row["indicator_id"] in REGIONAL_SERIES
    ]
    for row in regional_rows:
        if row["entity_id"] not in region_codes:
            row["flag"] = merge_flags(row["flag"], "no-nuts2024-boundary")
    country_aggregates, population_country = aggregate_nuts2_to_country(regional_rows, region_features)
    observations.extend(country_aggregates)
    observations.extend(derive_electricity_indicators(fetch_electricity_balances(), population_country))
    observations = [
        row for row in observations
        if row["level"] == "nuts2" or row["entity_id"] in country_codes
    ]

    # Keep one explicit row per CEER country/indicator/year, including nulls. Other
    # sources contribute only observations they actually published; absent rows are
    # counted in coverage.json rather than filled.
    observations.sort(key=lambda row: (
        row["level"], row["entity_id"], row["indicator_id"], row["year"]
    ))
    validate_observations(observations)
    catalogue = build_catalogue(observations)
    coverage = build_coverage(ceer_rows, retrieved_at)
    coverage_regions = region_codes | {
        row["entity_id"] for row in observations if row["level"] == "nuts2"
    }
    coverage["allIndicators"] = _coverage_summary(
        observations,
        catalogue,
        country_codes,
        coverage_regions,
        {row["geo"] for row in ceer_rows},
    )
    coverage["summaryYears"] = [FIRST_YEAR, LAST_YEAR]
    entities = _entity_names(country_geojson, nuts2_geojson, ceer_rows)
    filtered_country_geojson = {
        **country_geojson,
        "features": [
            feature for feature in country_geojson["features"]
            if COUNTRY_ALIASES.get(str(feature.get("properties", {}).get("CNTR_ID", "")),
                                   str(feature.get("properties", {}).get("CNTR_ID", ""))) in country_codes
        ],
    }

    source_by_id = {entry["id"]: entry for entry in catalogue}
    metadata = {
        "retrievedAt": retrieved_at,
        "sources": {
            indicator_id: {
                "url": entry["source"],
                "name": entry["source_name"],
                "dataset": entry.get("dataset"),
                "latestYear": entry["latest_year"],
                "licence": (
                    "See CEER report and national source terms."
                    if indicator_id in CEER_IDS or indicator_id in {"caidi", "saidi_exceptional_gap"}
                    else "See UNDP Human Development Report data reuse terms."
                    if indicator_id == "human_development_index"
                    else f"Eurostat reuse policy: {EUROSTAT_COPYRIGHT}"
                ),
            }
            for indicator_id, entry in source_by_id.items()
        },
        "documentation": {
            "eurostatApi": EUROSTAT_API_GUIDE,
            "eurostatApiGeoLevel": EUROSTAT_API_MIGRATION_GUIDE,
            "electricityBalanceDefinitions": ELECTRICITY_STATISTICS,
            "renewableGrossConsumption": RENEWABLES_STATISTICS,
            "nutsBoundariesLicence": GISCO_TERMS,
        },
        "aggregation": {
            "window": [FIRST_YEAR, LAST_YEAR],
            "countryMean": "NUTS 2 values are aggregated only for matching years, weighted by demo_r_d2jan population. Population coverage and regional counts are attached in flag. Aggregates use available matched regions only; no absent regional values are imputed.",
            "electricityUse": "nrg_cb_e FC in GWh multiplied by 1,000,000 and divided by same-year country population summed from NUTS 2.",
            "netImportsShare": "(nrg_cb_e IMP minus EXP) divided by AFC, multiplied by 100. Negative values are net exports.",
            "caidi": "Computed in the interface as same-year default SAIDI divided by SAIFI; never stored.",
            "exceptionalGap": "Computed in the interface as same-year SAIDI including exceptional events minus excluding them; never stored and not interpreted as storm exposure alone.",
        },
        "limitations": [
            "CEER source table has 39 countries and 234 rows per each of its six SAIDI/SAIFI variants for 2019–2024; missing values remain null.",
            "CEER gaps are not filled from a different indicator definition. The 2024 excluding-exceptional series has 28 SAIDI countries and 27 SAIFI countries with a reported value; the including-exceptional series adds only two countries to each.",
            "National reliability definitions differ by voltage coverage, planned outages, exceptional-event treatment, and measurement methods; see coverage.json and the CEER comparability note.",
            "GDP and quality-of-life source observations remain NUTS 2. Country-level weighted means are separate comparison rows, not substitutes for regional values.",
            "HDI is retained for country overview only and is excluded from correlation and model use.",
            "No population-density, cable-undergrounding, or weather-exposure series has been added; harmonised sources were not verified.",
            "Some Eurostat regional codes have no matching NUTS 2024 boundary. Their observations remain in the tidy table with a flag and are excluded from maps and country aggregates.",
        ],
        "hdiRetrievedAt": hdi_retrieved_at,
    }

    def write_json(name: str, value: Any) -> None:
        (OUT / name).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")

    write_json("observations.json", observations)
    write_json("indicators.json", catalogue)
    write_json("coverage.json", coverage)
    write_json("metadata.json", metadata)
    write_json("entities.json", entities)
    write_json("countries.geojson", filtered_country_geojson)
    write_json("nuts2-2024.geojson", nuts2_geojson)
    with (OUT / "observations.csv").open("w", newline="", encoding="utf-8-sig") as file:
        fields = ["entity_id", "level", "indicator_id", "year", "value", "unit", "flag"]
        writer = csv.DictWriter(file, fieldnames=fields)
        writer.writeheader()
        writer.writerows(observations)

    row_counts: dict[str, dict[str, int]] = {}
    for entry in catalogue:
        indicator_id = entry["id"]
        rows = [row for row in observations if row["indicator_id"] == indicator_id]
        row_counts[indicator_id] = {
            "rows": len(rows),
            "values": sum(row["value"] is not None for row in rows),
            "missing": sum(row["value"] is None for row in rows),
        }
    write_json("row-counts.json", row_counts)
    print(f"Wrote {len(observations)} tidy rows to {OUT / 'observations.csv'}")
    for indicator_id, counts in row_counts.items():
        if counts["rows"]:
            print(f"{indicator_id}: rows={counts['rows']} values={counts['values']} missing={counts['missing']}")
    print(
        f"CEER: {len(ceer_rows)} source cells; {len(coverage['countries'])} countries; "
        f"{sum(summary['nHumanChecked'] for summary in coverage['indicators'].values())} human-checked values."
    )
    return {"observations": observations, "catalogue": catalogue, "coverage": coverage, "row_counts": row_counts}


if __name__ == "__main__":
    try:
        build()
    except (RuntimeError, OSError, pd.errors.ParserError) as error:
        print(f"DATA PIPELINE FAILED: {error}", file=sys.stderr)
        print("Check network access, Eurostat/GISCO availability, and pipeline/input/reliability.csv.", file=sys.stderr)
        sys.exit(1)
