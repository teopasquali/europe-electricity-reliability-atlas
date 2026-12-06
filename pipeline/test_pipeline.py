import unittest

from data_pipeline import (
    CEER_SOURCE_TO_ID,
    INDICATOR_DEFINITIONS,
    aggregate_nuts2_to_country,
    build_catalogue,
    build_ceer_observations,
    build_coverage,
    derive_electricity_indicators,
    jsonstat_row_status,
    jsonstat_rows,
    latest_by_geo,
    _coverage_summary,
    validate_observations,
)


class JsonStatTests(unittest.TestCase):
    def setUp(self):
        self.payload = {
            "id": ["geo", "time"],
            "size": [2, 2],
            "dimension": {
                "geo": {"category": {"index": {"AA": 0, "BB": 1}}},
                "time": {"category": {"index": {"2023": 0, "2024": 1}}},
            },
            "value": {"1": 4.5, "2": 8.0},
            "status": {"1": "p"},
        }

    def test_decodes_sparse_json_stat_by_dimension(self):
        self.assertEqual(
            jsonstat_rows(self.payload),
            [
                {"geo": "AA", "time": "2024", "value": 4.5},
                {"geo": "BB", "time": "2023", "value": 8.0},
            ],
        )

    def test_reads_status_by_flattened_coordinate(self):
        row = jsonstat_rows(self.payload)[0]
        self.assertEqual(jsonstat_row_status(self.payload, row), "p")
        self.assertEqual(jsonstat_row_status(self.payload, jsonstat_rows(self.payload)[1]), "")

    def test_rejects_malformed_schema(self):
        with self.assertRaises(RuntimeError):
            jsonstat_rows({"value": [1]})

    def test_latest_value_keeps_year_period_and_status(self):
        payload = {
            "id": ["freq", "geo", "time"],
            "size": [1, 2, 2],
            "dimension": {
                "freq": {"category": {"index": {"A": 0}}},
                "geo": {"category": {"index": {"AA": 0, "BB": 1}}},
                "time": {"category": {"index": {"2023": 0, "2024": 1}}},
            },
            "value": {"0": 1, "1": 2, "2": 3, "3": 4},
            "status": {"1": "p"},
        }
        self.assertEqual(
            latest_by_geo(payload, "test"),
            {"AA": (2.0, 2024, "p", "2024"), "BB": (4.0, 2024, "", "2024")},
        )


class TidyDataTests(unittest.TestCase):
    def test_ceer_rows_keep_missing_values_and_definition_flags(self):
        source = {
            "geo": "UK",
            "country_code": "GB",
            "country": "United Kingdom",
            "source_indicator": "saidi_unplanned_without_exceptional",
            "indicator_id": "saidi_unplanned_excl_exceptional",
            "year": 2024,
            "value": 12.5,
            "unit": "minutes per customer per year",
            "coverage_status": "different-definition",
            "default_series": False,
            "verification": "human-checked",
            "source_page": 103,
            "includes_exceptional_events": False,
            "voltage_levels_note": "Transmission only",
        }
        row = build_ceer_observations([source])[0]
        self.assertEqual(row["indicator_id"], "saidi_unplanned_excl_exceptional")
        self.assertEqual(row["value"], 12.5)
        self.assertIn("different-definition", row["flag"])
        self.assertIn("source-page=103", row["flag"])
        self.assertEqual(set(row), {"entity_id", "level", "indicator_id", "year", "value", "unit", "flag"})

    def test_coverage_counts_missing_and_different_definition(self):
        rows = [
            {
                "geo": "AA", "country_code": "AA", "country": "Example",
                "indicator_id": "saidi_planned", "source_indicator": "saidi_planned",
                "year": 2019, "value": 1.0, "coverage_status": "value",
                "default_series": True, "verification": "human-checked",
            },
            {
                "geo": "AA", "country_code": "AA", "country": "Example",
                "indicator_id": "saidi_planned", "source_indicator": "saidi_planned",
                "year": 2020, "value": 2.0, "coverage_status": "different-definition",
                "default_series": False, "verification": "machine",
            },
        ]
        coverage = build_coverage(rows, "2026-01-01T00:00:00+00:00")
        summary = coverage["indicators"]["saidi_planned"]
        cell = coverage["countries"][0]["indicators"]["saidi_planned"]
        self.assertEqual(
            (summary["nValue"], summary["nDifferentDefinition"], summary["nMissing"]),
            (1, 1, 4),
        )
        self.assertEqual((cell["nDefaultSeries"], cell["byYear"]["2020"]), (1, "different-definition"))

    def test_indicator_coverage_separates_different_definition_from_missing(self):
        observations = [
            {
                "entity_id": "AA", "level": "country",
                "indicator_id": "saidi_unplanned_excl_exceptional",
                "year": 2019, "value": 10.0, "unit": "minutes", "flag": "value",
            },
            {
                "entity_id": "AA", "level": "country",
                "indicator_id": "saidi_unplanned_excl_exceptional",
                "year": 2020, "value": 12.0, "unit": "minutes", "flag": "different-definition",
            },
        ]
        summary = _coverage_summary(
            observations,
            [{"id": "saidi_unplanned_excl_exceptional", "level": "country"}],
            {"AA"},
            set(),
            {"AA"},
        )["saidi_unplanned_excl_exceptional"]
        self.assertEqual(
            (summary["nValue"], summary["nDifferentDefinition"], summary["nMissing"], summary["nExpected"]),
            (1, 1, 4, 6),
        )

    def test_population_weighted_country_mean_uses_same_year_population(self):
        regional = [
            {"entity_id": "AA01", "level": "nuts2", "indicator_id": "population_nuts2",
             "year": 2024, "value": 100.0, "unit": "persons", "flag": ""},
            {"entity_id": "AA02", "level": "nuts2", "indicator_id": "population_nuts2",
             "year": 2024, "value": 300.0, "unit": "persons", "flag": ""},
            {"entity_id": "AA01", "level": "nuts2", "indicator_id": "unemployment_rate_nuts2",
             "year": 2024, "value": 10.0, "unit": "percent", "flag": ""},
            {"entity_id": "AA02", "level": "nuts2", "indicator_id": "unemployment_rate_nuts2",
             "year": 2024, "value": 20.0, "unit": "percent", "flag": ""},
        ]
        features = [
            {"properties": {"NUTS_ID": "AA01"}},
            {"properties": {"NUTS_ID": "AA02"}},
        ]
        aggregates, population = aggregate_nuts2_to_country(regional, features)
        unemployment = next(row for row in aggregates if row["indicator_id"] == "unemployment_rate_nuts2")
        self.assertEqual(unemployment["value"], 17.5)
        self.assertIn("population-weighted-mean", unemployment["flag"])
        self.assertEqual(population[("AA", 2024)][0], 400.0)

    def test_net_imports_and_use_per_person_use_documented_denominators(self):
        balances = {
            code: [{
                "entity_id": "DE", "level": "country", "indicator_id": f"_balance_{code}",
                "year": 2024, "value": value, "unit": "GWh", "flag": "",
            }]
            for code, value in {"IMP": 120.0, "EXP": 80.0, "AFC": 800.0, "FC": 600.0}.items()
        }
        rows = derive_electricity_indicators(balances, {("DE", 2024): (2000.0, "population")})
        by_id = {row["indicator_id"]: row for row in rows}
        self.assertEqual(by_id["net_electricity_imports_share"]["value"], 5.0)
        self.assertEqual(by_id["electricity_use_per_person"]["value"], 300000.0)

    def test_catalogue_has_twelve_selector_indicators_and_five_domains(self):
        rows = [
            {
                "entity_id": "DE",
                "level": item["level"],
                "indicator_id": item["id"],
                "year": 2024,
                "value": 1.0,
                "unit": item["unit"],
                "flag": "",
            }
            for item in INDICATOR_DEFINITIONS
            if not item.get("derived")
        ]
        catalogue = build_catalogue(rows)
        selectable = [item for item in catalogue if item.get("map_enabled")]
        self.assertEqual(len(selectable), 12)
        self.assertEqual(
            {item["domain"] for item in selectable},
            {"Reliability", "Electricity system", "Economy", "Quality of life", "Context"},
        )
        self.assertEqual(
            {item["id"] for item in selectable if item["domain"] == "Reliability"},
            {"saidi_unplanned_excl_exceptional", "saifi_unplanned_excl_exceptional"},
        )
        self.assertEqual(
            len([item for item in catalogue if item["id"] in CEER_SOURCE_TO_ID.values()]),
            6,
        )

    def test_tidy_validation_rejects_missing_without_a_flag(self):
        row = {
            "entity_id": "DE", "level": "country",
            "indicator_id": "saidi_unplanned_excl_exceptional",
            "year": 2024, "value": None,
            "unit": "minutes per customer per year", "flag": "",
        }
        with self.assertRaises(RuntimeError):
            validate_observations([row])

    def test_tidy_validation_allows_energy_shares_above_100_and_negative_net_exports(self):
        base = {
            "entity_id": "NO",
            "level": "country",
            "year": 2024,
            "unit": "percent",
            "flag": "",
        }
        rows = [
            {**base, "indicator_id": "renewable_share_gross_electricity_consumption", "value": 122.0},
            {**base, "indicator_id": "net_electricity_imports_share", "value": -12.0},
        ]
        validate_observations(rows)


if __name__ == "__main__":
    unittest.main()
