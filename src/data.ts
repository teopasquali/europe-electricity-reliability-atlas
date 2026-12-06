import type {
  AtlasData,
  CoverageData,
  Entity,
  IndicatorDefinition,
  IndicatorId,
  Metadata,
  Observation,
} from "./types";

const indicatorIds: IndicatorId[] = [
  "saidi_unplanned_excl_exceptional",
  "saifi_unplanned_excl_exceptional",
  "saidi_planned",
  "saidi_unplanned_incl_exceptional",
  "saifi_planned",
  "saifi_unplanned_incl_exceptional",
  "caidi",
  "saidi_exceptional_gap",
  "renewable_share_gross_electricity_consumption",
  "net_electricity_imports_share",
  "electricity_use_per_person",
  "household_electricity_price",
  "gdp_per_capita_pps_nuts2",
  "unemployment_rate_nuts2",
  "life_expectancy_at_birth_nuts2",
  "at_risk_of_poverty_or_social_exclusion_nuts2",
  "unable_to_keep_home_warm",
  "population_nuts2",
  "human_development_index",
];

export function publicAsset(path: string): string {
  return `${import.meta.env.BASE_URL}${path}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isIndicatorId(value: unknown): value is IndicatorId {
  return typeof value === "string" && indicatorIds.includes(value as IndicatorId);
}

function isObservation(value: unknown): value is Observation {
  if (!isRecord(value)) return false;
  return typeof value.entity_id === "string" &&
    (value.level === "country" || value.level === "nuts2") &&
    isIndicatorId(value.indicator_id) &&
    typeof value.year === "number" &&
    (value.value === null || typeof value.value === "number") &&
    typeof value.unit === "string" && typeof value.flag === "string";
}

function isIndicator(value: unknown): value is IndicatorDefinition {
  if (!isRecord(value)) return false;
  return isIndicatorId(value.id) &&
    typeof value.label === "string" &&
    typeof value.domain === "string" &&
    typeof value.unit === "string" &&
    typeof value.definition === "string" &&
    (typeof value.higher_is_better === "boolean" || value.higher_is_better === null) &&
    (value.level === "country" || value.level === "nuts2") &&
    typeof value.source === "string" &&
    typeof value.source_name === "string" &&
    (typeof value.latest_year === "number" || value.latest_year === null) &&
    ["outcome", "explanatory", "control"].includes(String(value.role)) &&
    typeof value.map_enabled === "boolean";
}

function isEntity(value: unknown): value is Entity {
  if (!isRecord(value)) return false;
  return typeof value.entity_id === "string" &&
    (value.level === "country" || value.level === "nuts2") &&
    typeof value.name === "string";
}

function isFeatureCollection(value: unknown): value is GeoJSON.FeatureCollection {
  return isRecord(value) && value.type === "FeatureCollection" && Array.isArray(value.features);
}

function isCoverage(value: unknown): value is CoverageData {
  if (!isRecord(value)) return false;
  return typeof value.retrievedAt === "string" &&
    Array.isArray(value.years) &&
    isRecord(value.indicators) &&
    Array.isArray(value.countries) &&
    isRecord(value.allIndicators) &&
    Array.isArray(value.summaryYears);
}

function isMetadata(value: unknown): value is Metadata {
  return isRecord(value) &&
    typeof value.retrievedAt === "string" &&
    isRecord(value.sources) &&
    isRecord(value.documentation) &&
    isRecord(value.aggregation) &&
    Array.isArray(value.limitations) &&
    typeof value.hdiRetrievedAt === "string";
}

async function loadJson(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status}). Run the data pipeline and reload.`);
  return response.json() as Promise<unknown>;
}

export async function loadAtlasData(): Promise<AtlasData> {
  const [observationsData, indicatorsData, entitiesData, metadataData, countryGeojsonData, nuts2GeojsonData, coverageData] =
    await Promise.all([
      loadJson(publicAsset("data/observations.json")),
      loadJson(publicAsset("data/indicators.json")),
      loadJson(publicAsset("data/entities.json")),
      loadJson(publicAsset("data/metadata.json")),
      loadJson(publicAsset("data/countries.geojson")),
      loadJson(publicAsset("data/nuts2-2024.geojson")),
      loadJson(publicAsset("data/coverage.json")),
    ]);

  if (!Array.isArray(observationsData) || !observationsData.every(isObservation)) {
    throw new Error("The observation table has an invalid schema. Rerun the data pipeline.");
  }
  if (!Array.isArray(indicatorsData) || !indicatorsData.every(isIndicator)) {
    throw new Error("The indicator catalogue has an invalid schema. Rerun the data pipeline.");
  }
  if (!Array.isArray(entitiesData) || !entitiesData.every(isEntity)) {
    throw new Error("The entity catalogue has an invalid schema. Rerun the data pipeline.");
  }
  if (!isMetadata(metadataData) || !isCoverage(coverageData)) {
    throw new Error("The metadata or coverage file has an invalid schema. Rerun the data pipeline.");
  }
  if (!isFeatureCollection(countryGeojsonData) || !isFeatureCollection(nuts2GeojsonData)) {
    throw new Error("The boundary files have an invalid schema. Rerun the data pipeline.");
  }

  const indicatorIds = new Set(indicatorsData.map((item) => item.id));
  if (observationsData.some((row) => !indicatorIds.has(row.indicator_id))) {
    throw new Error("The observation table contains an indicator missing from the catalogue.");
  }

  return {
    observations: observationsData,
    indicators: indicatorsData,
    entities: entitiesData,
    metadata: metadataData,
    countryGeojson: countryGeojsonData,
    nuts2Geojson: nuts2GeojsonData,
    coverage: coverageData,
  };
}
