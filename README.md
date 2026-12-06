# Europe’s Reliability Gap Atlas

A static React and TypeScript atlas for comparing country-level electricity reliability with country and NUTS 2 electricity, economy, and quality-of-life data. Missing source observations remain missing.

This project is an extension of my STA130 project, applying statistical reasoning and data visualization to electricity reliability across Europe.

## Setup

- Node.js 20+ and npm
- Python 3.10+ and pip

```powershell
npm.cmd install
python -m pip install -r pipeline/requirements.txt
python pipeline/run_pipeline.py
npm.cmd run dev
```

The pipeline downloads the selected Eurostat series, UNDP HDI, and Eurostat GISCO boundaries. It reads the extracted CEER observations from `pipeline/input/reliability.csv`. It writes:

- `public/data/observations.csv` and `observations.json`: the tidy table (`entity_id`, `level`, `indicator_id`, `year`, `value`, `unit`, `flag`)
- `public/data/indicators.json`: definitions and the 12 map-enabled measures grouped by domain
- `public/data/entities.json`: country and NUTS 2 labels
- `public/data/coverage.json`: CEER country-by-indicator coverage and counts for all source indicators
- `public/data/metadata.json` and `row-counts.json`: retrieval information, methods, limitations, and per-indicator row counts
- `public/data/countries.geojson` and `nuts2-2024.geojson`: map boundaries

Source observations are never interpolated or substituted. CEER’s six published SAIDI/SAIFI variants remain in the tidy download. The map selector uses only unplanned SAIDI and SAIFI excluding exceptional events. Rows with a different-definition flag are excluded from those headline series.

## Data definitions

### Reliability

The CEER Benchmarking Report 7.1 supplies six country-level variants for 2019–2024. [The extraction script](pipeline/extract_ceer.py) retains the source page, source URL, coverage status, verification, and definition notes. The raw extraction table is `pipeline/input/reliability.csv`; missing values stay blank and different-definition observations remain flagged.

The UI derives CAIDI as SAIDI divided by SAIFI for a matching country and year. It also shows one exceptional-event difference chart, calculated as SAIDI including exceptional events minus SAIDI excluding them for a matching year. Neither derived figure is added to the stored observations.

### Eurostat and UNDP

| Indicator | Dataset | Geographic level | Definition used |
|---|---|---|---|
| Renewable share of gross electricity consumption | `nrg_ind_ren` | Country | Renewable electricity balance `REN_ELC`; values above 100% are retained as reported. |
| Net imports share | `nrg_cb_e` | Country | `(IMP - EXP) / AFC * 100`; negative values indicate net exports. |
| Electricity use per person | `nrg_cb_e`, `demo_r_d2jan` | Country | `FC` in GWh multiplied by 1,000,000 and divided by same-year NUTS 2 population. |
| Household electricity price | `nrg_pc_204` | Country | 2,500–4,999 kWh annual band, taxes included, latest available half-year. |
| GDP per capita in PPS | `nama_10r_2gdp` | NUTS 2 | Regional PPS per inhabitant. Population-weighted country means are separately flagged. |
| Unemployment rate | `tgs00010` | NUTS 2 | Total sex, age 15–74, all education levels. |
| Life expectancy at birth | `demo_r_mlifexp` | NUTS 2 | Total sex and age under one year. |
| At risk of poverty or social exclusion | `ilc_peps11n` | NUTS 2 | Regional share of population. |
| Unable to keep home adequately warm | `ilc_mdes01` | Country | Total household composition and poverty threshold. |
| Human Development Index | UNDP HDR 2025 time series | Country | 2023 overview only; excluded from correlations and models because the index includes income and life expectancy. |
| Population | `demo_r_d2jan` | NUTS 2 | Used to weight country comparisons and calculate electricity use per person. |

Regional country means use only regions with a value and same-year population. The `flag` records included region and population coverage. Regional observations remain at NUTS 2; country aggregates have `level=country`. The two levels are not combined in a statistical model.

Some Eurostat regional codes have no matching NUTS 2024 boundary. Their source observations remain in the tidy table with a `no-nuts2024-boundary` flag, but are excluded from map rendering and country aggregates.

Eurostat’s API uses JSON-stat 2.0. The pipeline uses `geoLevel=nuts2` for regional requests and `geoLevel=country` for country requests. Reference documentation: [API getting started](https://ec.europa.eu/eurostat/web/user-guides/data-browser/api-data-access/api-getting-started) and [API migration / geographic levels](https://ec.europa.eu/eurostat/web/user-guides/data-browser/api-data-access/api-migrating/json).

## Boundaries and reuse

- Country boundaries: [Eurostat GISCO, NUTS 2024](https://gisco-services.ec.europa.eu/distribution/v2/countries/geojson/CNTR_RG_01M_2024_4326.geojson)
- NUTS 2 boundaries: [Eurostat GISCO, NUTS 2024](https://gisco-services.ec.europa.eu/distribution/v2/nuts/geojson/NUTS_RG_01M_2024_4326_LEVL_2.geojson)
- [Eurostat reuse terms](https://ec.europa.eu/eurostat/about-us/policies/copyright)
- [GISCO data and licence information](https://ec.europa.eu/eurostat/web/gisco/geodata/reference-data/administrative-units-statistical-units)
- [UNDP HDR data and downloads](https://hdr.undp.org/data-center/documentation-and-downloads)

The generated metadata records retrieval dates, source links, data limitations, and the population-weighting method. Map boundaries require EuroGeographics attribution; consult the GISCO licence terms.

The country map omits Russia’s full boundary so its scale remains useful for the rest of Europe. Russian observations remain in the tidy dataset and non-map summaries.

The atlas map uses four fixed duration bands for unplanned outage duration (<30, 30–<90, 90–<180, and 180+ minutes); other measures use five quantile bands to keep differences visible when values are unevenly distributed. Each map has its own measure-specific legend. Use the Data analysis scatter plot to explore relationships between measures for places with matching data; it does not imply cause and effect.

## Reading the analysis

The Data analysis tab starts with a plain-language summary, then shows a value histogram with average and middle-value markers and a normal-curve reference, a scatter plot comparing two measures for places with matching data, the ten highest reported values, a selected place’s annual series, exceptional-event differences, and source coverage. The measure, year, geography, and comparison-measure controls filter the relevant charts. Scatter plots summarize the direction of an observed relationship; they do not imply cause and effect. The normal curve is a visual reference, not a claim that the observations follow a normal distribution. Detailed records and the country-by-year CEER matrix are under Method. The page does not calculate regressions, Q–Q diagnostics, Lorenz curves, or Moran’s I.

## Images

The three editor-supplied photographs are self-hosted as WebP files in `public/images/`. Their dimensions are reserved in the page layout, and images below the opening section load lazily.

## Validation

```powershell
python -m unittest discover -s pipeline -p "test_*.py"
npm.cmd test
npm.cmd run build
```

## Deployment

GitHub Pages deploys the production build from the `main` branch using the workflow in `.github/workflows/pages.yml`. The Vite production build uses the repository subpath; local development remains available at the root URL.

Run the pipeline before the production build when refreshing source data. No maps API key is required; the maps use locally bundled GISCO GeoJSON.
