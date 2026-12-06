"""Command-line entry point for the atlas data pipeline."""

from __future__ import annotations

import sys

import pandas as pd

from data_pipeline import build


if __name__ == "__main__":
    try:
        build()
    except (RuntimeError, OSError, pd.errors.ParserError) as error:
        print(f"DATA PIPELINE FAILED: {error}", file=sys.stderr)
        print(
            "Check network access, Eurostat/GISCO availability, and pipeline/input/reliability.csv.",
            file=sys.stderr,
        )
        sys.exit(1)
