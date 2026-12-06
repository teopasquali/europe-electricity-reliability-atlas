"""Extract CEER electricity reliability tables and preserve verification evidence."""

from __future__ import annotations

import csv
import calendar
import html
import json
import re
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any

import pymupdf as fitz
import pdfplumber

ROOT = Path(__file__).resolve().parents[1]
INPUT = ROOT / "pipeline" / "input"
PDF = INPUT / "CEER-Benchmarking-Report-7.1.pdf"
CSV_PATH = INPUT / "reliability.csv"
RAW_PATH = INPUT / "reliability-raw-extraction.json"
VERIFICATION_DIR = INPUT / "verification"
PDF_URL = (
    "https://www.ceer.eu/wp-content/uploads/2026/11/"
    "GA205_05-1_Benchmark-report-on-the-quality-of-supply-FINAL.pdf"
)

YEARS = tuple(range(2019, 2025))
COUNTRIES = {
    "AL": "Albania", "AT": "Austria", "BA": "Bosnia and Herzegovina",
    "BE": "Belgium", "BG": "Bulgaria", "CH": "Switzerland", "CY": "Cyprus",
    "CZ": "Czechia", "DE": "Germany", "DK": "Denmark", "EE": "Estonia",
    "EL": "Greece", "ES": "Spain", "FI": "Finland", "FR": "France",
    "GB": "Great Britain", "GE": "Georgia", "HR": "Croatia", "HU": "Hungary",
    "IE": "Ireland", "IS": "Iceland", "IT": "Italy", "KS": "Kosovo",
    "LT": "Lithuania", "LU": "Luxembourg", "LV": "Latvia", "MD": "Moldova",
    "ME": "Montenegro", "MK": "North Macedonia", "MT": "Malta",
    "NL": "The Netherlands", "NO": "Norway", "PL": "Poland", "PT": "Portugal",
    "RO": "Romania", "RS": "Serbia", "SE": "Sweden", "SI": "Slovenia",
    "UA": "Ukraine",
}
TABLES = {
    101: ("saidi_unplanned_without_exceptional", "SAIDI unplanned without exceptional events", "minutes per customer per year", False),
    102: ("saidi_unplanned_with_exceptional", "SAIDI unplanned with exceptional events", "minutes per customer per year", True),
    103: ("saidi_planned", "SAIDI planned", "minutes per customer per year", None),
    104: ("saifi_unplanned_without_exceptional", "SAIFI unplanned without exceptional events", "interruptions per customer per year", False),
    105: ("saifi_unplanned_with_exceptional", "SAIFI unplanned with exceptional events", "interruptions per customer per year", True),
    106: ("saifi_planned", "SAIFI planned", "interruptions per customer per year", None),
}
TITLES = {
    101: "Table 21 – Electricity SAIDI unplanned without ee",
    102: "Table 22 – Electricity SAIDI unplanned with ee",
    103: "Table 23 – Electricity SAIDI planned",
    104: "Table 24 – Electricity SAIFI unplanned without ee",
    105: "Table 25 – Electricity SAIFI unplanned with ee",
    106: "Table 26 – Electricity SAIFI planned",
}
FOOTNOTE_CORRECTIONS = {
    ("PT", "saifi_planned"): {
        2019: "0.002", 2020: "0.003", 2021: "0.006",
        2022: "0.004", 2023: "0.003", 2024: "0.005",
    }
}
HUMAN_CHECKED_COUNTRIES = {
    101: {"AL", "DE", "EL", "GB", "GE", "MK", "PT", "UA"},
    102: {"BE", "CZ", "DE", "EL", "GB", "GE", "IE", "ME", "NO", "SI", "UA"},
    103: {"AT", "BE", "CH", "FR", "GE", "KS", "PT", "SE", "UA"},
    104: {"AT", "BA", "EL", "FR", "GB", "GE", "MK", "PT", "RO", "SI", "UA"},
    105: {"BE", "EE", "EL", "FI", "GB", "GE", "IE", "IS", "ME", "PT", "UA"},
    106: {"AT", "BE", "CH", "CZ", "EL", "FR", "GB", "IT", "KS", "PT", "UA"},
}

CSV_FIELDS = [
    "country", "country_code", "indicator", "year", "value", "unit",
    "includes_exceptional_events", "voltage_levels_note", "source_page",
    "report_page", "source_url", "retrieved_on", "verification",
    "source_table", "source_note", "coverage_status", "default_series",
    "regulator_checked",
]
NUMBER = re.compile(r"^[+-]?\d[\d,]*(?:\.\d+)?$")
COUNTRY_TOKEN = re.compile(r"^([A-Z]{2})(\d{1,2})?$")


def country_token(text: str) -> tuple[str | None, str | None]:
    cleaned = text.rstrip("*")
    match = COUNTRY_TOKEN.fullmatch(cleaned)
    if not match:
        return None, None
    code = match.group(1)
    return (code, match.group(2)) if code in COUNTRIES else (None, None)


def number_value(text: str) -> str | None:
    if not NUMBER.fullmatch(text):
        return None
    value = Decimal(text.replace(",", ""))
    if not value.is_finite() or value < 0:
        raise ValueError(f"Invalid non-negative CEER value: {text}")
    return format(value, "f")


def extract_page(page: pdfplumber.page.Page, page_number: int) -> dict[str, Any]:
    words = page.extract_words(x_tolerance=2, y_tolerance=2)
    headers = {
        int(word["text"]): word
        for word in words
        if word["text"].isdigit() and int(word["text"]) in YEARS and word["top"] < 160
    }
    if set(headers) != set(YEARS):
        raise RuntimeError(f"PDF page {page_number} does not contain all 2019–2024 table headings.")
    centers = {
        year: (float(word["x0"]) + float(word["x1"])) / 2
        for year, word in headers.items()
    }

    country_words: list[tuple[dict[str, Any], str, str | None]] = []
    for word in words:
        if float(word["x0"]) >= 130:
            continue
        code, embedded_note = country_token(str(word["text"]).upper())
        if code:
            country_words.append((word, code, embedded_note))

    rows: list[dict[str, Any]] = []
    for country_word, code, embedded_note in country_words:
        top = float(country_word["top"])
        values: dict[int, str] = {}
        cells: list[dict[str, Any]] = []
        for word in words:
            if float(word["x0"]) < 130 or abs(float(word["top"]) - top) > 4.5:
                continue
            raw_value = number_value(str(word["text"]))
            if raw_value is None:
                continue
            center = (float(word["x0"]) + float(word["x1"])) / 2
            year = min(centers, key=lambda candidate: abs(centers[candidate] - center))
            if year in values:
                raise RuntimeError(f"Two numeric cells matched {code} {year} on PDF page {page_number}.")
            values[year] = raw_value
            cells.append({
                "year": year,
                "text": str(word["text"]),
                "x0": float(word["x0"]),
                "top": float(word["top"]),
            })

        footnote = embedded_note
        if footnote is None:
            footnote_candidates = [
                word for word in words
                if 100 <= float(word["x0"]) <= 120
                and abs(float(word["top"]) - top) <= 4.5
                and str(word["text"]).isdigit()
            ]
            if footnote_candidates:
                footnote = min(
                    footnote_candidates,
                    key=lambda word: abs(float(word["top"]) - top),
                )["text"]
        rows.append({
            "country_code": code,
            "country": COUNTRIES[code],
            "footnote_marker": str(footnote) if footnote else "",
            "values": {year: values.get(year) for year in YEARS},
            "cells": cells,
            "row_top": top,
        })

    # A country can have a superscript note that the PDF parser emits as its own word.
    seen: set[str] = set()
    unique_rows = []
    for row in rows:
        if row["country_code"] in seen:
            raise RuntimeError(f"Duplicate {row['country_code']} row on PDF page {page_number}.")
        seen.add(row["country_code"])
        unique_rows.append(row)
    return {
        "page_number": page_number,
        "report_page": page_number - 1,
        "text": page.extract_text() or "",
        "words": [
            {"text": word["text"], "x0": word["x0"], "top": word["top"]}
            for word in words
            if word["top"] < 760
        ],
        "rows": unique_rows,
    }


def parse_footnotes(text: str) -> dict[str, str]:
    result: dict[str, str] = {}
    current: str | None = None
    for line in text.splitlines():
        if re.match(r"^\s*\d{3}/\d{3}\s*$", line):
            current = None
            continue
        match = re.match(r"^\s*(\d{1,2})(?:\s+|(?=[A-Za-z]))(.+?)\s*$", line)
        if match:
            current = match.group(1)
            result[current] = match.group(2).strip()
        elif current and line.strip() and not line.startswith("Table "):
            result[current] += " " + line.strip()
    return result


def is_coverage_note(note: str) -> bool:
    keywords = ("voltage", "transmission", "distribution", "flanders", "wallonia", "brussels")
    return any(keyword.casefold() in note.casefold() for keyword in keywords)


def render_verification(pages: list[dict[str, Any]], retrieved_on: str) -> None:
    VERIFICATION_DIR.mkdir(parents=True, exist_ok=True)
    doc = fitz.open(PDF)
    sections: list[str] = []
    for page_data in pages:
        page_number = page_data["page_number"]
        image_name = f"ceer-page-{page_number}.png"
        pixmap = doc[page_number - 1].get_pixmap(matrix=fitz.Matrix(1.65, 1.65), alpha=False)
        pixmap.save(VERIFICATION_DIR / image_name)
        indicator, label, unit, includes_events = TABLES[page_number]
        body_rows = []
        for row in page_data["rows"]:
            cells = "".join(
                f"<td>{html.escape(FOOTNOTE_CORRECTIONS.get((row['country_code'], indicator), {}).get(year, row['values'][year]) or '—')}</td>"
                for year in YEARS
            )
            note = row["footnote_marker"] or "—"
            checked = "human-checked sample" if row["country_code"] in HUMAN_CHECKED_COUNTRIES[page_number] else "machine only"
            body_rows.append(
                f"<tr><th>{html.escape(row['country'])} ({row['country_code']})</th>"
                f"{cells}<td>{html.escape(note)}</td><td>{html.escape(checked)}</td></tr>"
            )
        headings = "".join(f"<th>{year}</th>" for year in YEARS)
        sections.append(
            f"<section><h2>{html.escape(TITLES[page_number])} · PDF page {page_number}</h2>"
            f"<div class='compare'><figure><img src='{image_name}' alt='CEER report page {page_number}' "
            f"loading='lazy'><figcaption>Original PDF page · retrieved {retrieved_on}</figcaption></figure>"
            f"<div class='table-wrap'><table><thead><tr><th>Country</th>{headings}<th>Note</th><th>Verification</th></tr></thead>"
            f"<tbody>{''.join(body_rows)}</tbody></table></div></div></section>"
        )
    doc.close()
    html_doc = (
        "<!doctype html><html lang='en'><meta charset='utf-8'><meta name='viewport' "
        "content='width=device-width,initial-scale=1'><title>CEER table verification</title>"
        "<style>body{font:15px/1.45 Arial,sans-serif;margin:24px;color:#172923}"
        "h1{font:600 28px Georgia,serif}section{margin:40px 0;border-top:1px solid #999;padding-top:16px}"
        ".compare{display:grid;grid-template-columns:minmax(320px,1fr) minmax(500px,1.4fr);gap:20px;align-items:start}"
        "figure{margin:0}img{width:100%;height:auto;border:1px solid #aaa}figcaption{font-size:13px;margin-top:8px}"
        ".table-wrap{overflow:auto}table{border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{padding:5px 8px;"
        "border-bottom:1px solid #ddd;text-align:right;white-space:nowrap}th:first-child{text-align:left}"
        "@media(max-width:850px){.compare{grid-template-columns:1fr}}</style>"
        "<body><h1>CEER SAIDI/SAIFI source-page verification</h1>"
        "<p>Use each report image alongside its parsed values. Values marked human-checked in the CSV "
        "were compared against the rendered source page.</p>"
        f"{''.join(sections)}</body></html>"
    )
    (VERIFICATION_DIR / "index.html").write_text(html_doc, encoding="utf-8")


def extract() -> None:
    if not PDF.is_file():
        raise FileNotFoundError(f"Place the CEER source PDF at {PDF}.")
    retrieved_on = datetime.now(timezone.utc).date().isoformat()
    raw_pages: list[dict[str, Any]] = []
    with pdfplumber.open(PDF) as pdf:
        for page_number in TABLES:
            raw_pages.append(extract_page(pdf.pages[page_number - 1], page_number))

    footnotes = {
        page["page_number"]: parse_footnotes(page["text"])
        for page in raw_pages
    }
    country_codes = sorted({row["country_code"] for page in raw_pages for row in page["rows"]})
    row_by_table_country = {
        (page["page_number"], row["country_code"]): row
        for page in raw_pages
        for row in page["rows"]
    }

    output_rows: list[dict[str, Any]] = []
    raw_records: list[dict[str, Any]] = []
    for page_number, (indicator, label, unit, includes_events) in TABLES.items():
        notes = footnotes[page_number]
        for code in country_codes:
            source_row = row_by_table_country.get((page_number, code))
            for year in YEARS:
                raw_value = source_row["values"][year] if source_row else None
                value = raw_value
                note_marker = source_row["footnote_marker"] if source_row else ""
                source_note = notes.get(note_marker, "") if note_marker else ""
                corrected = FOOTNOTE_CORRECTIONS.get((code, indicator), {}).get(year)
                if corrected is not None:
                    value = corrected
                    source_note = notes.get(note_marker, source_note)
                status = "missing" if value is None else (
                    "different-definition" if source_note and is_coverage_note(source_note) else "value"
                )
                verification = (
                    "human-checked"
                    if value is not None and code in HUMAN_CHECKED_COUNTRIES[page_number]
                    else "machine"
                )
                output_rows.append({
                    "country": COUNTRIES[code],
                    "country_code": code,
                    "indicator": indicator,
                    "year": year,
                    "value": value or "",
                    "unit": unit,
                    "includes_exceptional_events": "" if includes_events is None else str(includes_events).lower(),
                    "voltage_levels_note": source_note if source_note and is_coverage_note(source_note) else "",
                    "source_page": page_number,
                    "report_page": page_number - 1,
                    "source_url": f"{PDF_URL}#page={page_number}",
                    "retrieved_on": retrieved_on,
                    "verification": verification,
                    "source_table": TITLES[page_number],
                    "source_note": source_note,
                    "coverage_status": status,
                    "default_series": "true" if status == "value" else "false",
                    "regulator_checked": "false",
                })
                raw_records.append({
                    "country_code": code,
                    "indicator": indicator,
                    "year": year,
                    "pdf_value_raw": raw_value,
                    "value": value,
                    "note_marker": note_marker,
                    "source_note": source_note,
                    "verification": verification,
                })

    validate_output_rows(output_rows)
    with CSV_PATH.open("w", newline="", encoding="utf-8-sig") as file:
        writer = csv.DictWriter(file, fieldnames=CSV_FIELDS)
        writer.writeheader()
        writer.writerows(output_rows)
    RAW_PATH.write_text(json.dumps({
        "source_pdf": PDF.name,
        "source_url": PDF_URL,
        "retrieved_on": retrieved_on,
        "extraction_method": "pdfplumber word positions; values assigned to year columns by x-coordinate",
        "tables": [
            {
                **page,
                "table": TITLES[page["page_number"]],
                "footnotes": footnotes[page["page_number"]],
            }
            for page in raw_pages
        ],
        "normalized_cells": raw_records,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    render_verification(raw_pages, retrieved_on)
    values_by_indicator = {
        indicator: sum(
            row["indicator"] == indicator and row["value"] != ""
            for row in output_rows
        )
        for indicator, *_ in TABLES.values()
    }
    print(f"Extracted {len(output_rows)} country-indicator-year cells across {len(country_codes)} countries.")
    print("Non-missing values by indicator:", json.dumps(values_by_indicator, sort_keys=True))
    print(f"Tidy CSV: {CSV_PATH}")
    print(f"Raw extraction: {RAW_PATH}")
    print(f"Rendered verification pages: {VERIFICATION_DIR}")


def validate_output_rows(rows: list[dict[str, Any]]) -> None:
    for row in rows:
        year = int(row["year"])
        if year not in YEARS:
            raise ValueError(f"Unexpected CEER observation year: {year}")
        if not row["value"]:
            continue
        value = Decimal(str(row["value"]))
        if not value.is_finite() or value < 0:
            raise ValueError(f"Invalid non-negative CEER value: {row['country_code']} {year} {value}")
        if row["unit"] == "minutes per customer per year":
            minutes_in_year = (366 if calendar.isleap(year) else 365) * 24 * 60
            if value > minutes_in_year:
                raise ValueError(
                    f"SAIDI exceeds the minutes in {year}: {row['country_code']} {value}"
                )


if __name__ == "__main__":
    extract()
