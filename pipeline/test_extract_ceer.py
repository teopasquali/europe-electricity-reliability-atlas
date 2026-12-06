import unittest

from extract_ceer import YEARS, number_value, parse_footnotes, validate_output_rows


class CEERExtractionTests(unittest.TestCase):
    def test_footnotes_without_separator_do_not_merge(self):
        footnotes = parse_footnotes(
            "12Greek values refer to transmission.\n"
            "13French values cover low voltage.\n"
            "100/120\n"
            "14Flanders only."
        )
        self.assertEqual(
            footnotes,
            {
                "12": "Greek values refer to transmission.",
                "13": "French values cover low voltage.",
                "14": "Flanders only.",
            },
        )

    def test_non_negative_values_and_years_are_validated(self):
        self.assertEqual(number_value("0.00"), "0.00")
        with self.assertRaises(ValueError):
            number_value("-1.00")
        row = {
            "country_code": "AA",
            "year": 2024,
            "value": "527040",
            "unit": "minutes per customer per year",
        }
        validate_output_rows([row])
        with self.assertRaises(ValueError):
            validate_output_rows([{**row, "value": "527041"}])
        with self.assertRaises(ValueError):
            validate_output_rows([{**row, "year": 2025}])
        self.assertEqual(YEARS, (2019, 2020, 2021, 2022, 2023, 2024))


if __name__ == "__main__":
    unittest.main()
