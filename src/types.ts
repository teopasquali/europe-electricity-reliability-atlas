export type ObservationLevel = "country" | "nuts2";

export type IndicatorId =
  | "saidi_unplanned_excl_exceptional"
  | "saifi_unplanned_excl_exceptional"
  | "saidi_planned"
  | "saidi_unplanned_incl_exceptional"
  | "saifi_planned"
  | "saifi_unplanned_incl_exceptional"
  | "caidi"
  | "saidi_exceptional_gap"
  | "renewable_share_gross_electricity_consumption"
  | "net_electricity_imports_share"
  | "electricity_use_per_person"
  | "household_electricity_price"
  | "gdp_per_capita_pps_nuts2"
  | "unemployment_rate_nuts2"
  | "life_expectancy_at_birth_nuts2"
  | "at_risk_of_poverty_or_social_exclusion_nuts2"
  | "unable_to_keep_home_warm"
  | "population_nuts2"
  | "human_development_index";

export interface IndicatorDefinition {
  id: IndicatorId;
  label: string;
  domain: string;
  unit: string;
  definition: string;
  higher_is_better: boolean | null;
  level: ObservationLevel;
  source: string;
  source_name: string;
  latest_year: number | null;
  role: "outcome" | "explanatory" | "control";
  map_enabled: boolean;
  derived?: boolean;
  stored?: boolean;
  overview_only?: boolean;
  comparison_window?: [number, number] | null;
}

export interface Observation {
  entity_id: string;
  level: ObservationLevel;
  indicator_id: IndicatorId;
  year: number;
  value: number | null;
  unit: string;
  flag: string;
}

export interface Entity {
  entity_id: string;
  level: ObservationLevel;
  name: string;
}

export interface CoverageCell {
  nValue: number;
  nMissing: number;
  nDifferentDefinition: number;
  nDefaultSeries: number;
  byYear: Record<string, "value" | "missing" | "different-definition">;
}

export interface CoverageCountry {
  geo: string;
  countryCode: string;
  country: string;
  indicators: Record<string, CoverageCell>;
}

export interface CoverageIndicatorSummary {
  nValue: number;
  nMissing: number;
  nDifferentDefinition: number;
  nDefaultSeries: number;
  nHumanChecked: number;
  nCountriesWithDefaultValues: number;
  source_indicator?: string;
}

export interface AllIndicatorCoverage {
  level: ObservationLevel;
  nEntitiesExpected: number;
  nExpected: number;
  nValue: number;
  nMissing: number;
  nDifferentDefinition: number;
  latestYear: number | null;
}

export interface CoverageData {
  retrievedAt: string;
  years: number[];
  indicators: Record<string, CoverageIndicatorSummary>;
  countries: CoverageCountry[];
  allIndicators: Record<string, AllIndicatorCoverage>;
  summaryYears: [number, number];
}

export interface Metadata {
  retrievedAt: string;
  sources: Record<string, {
    url: string;
    name: string;
    dataset?: string;
    latestYear: number | null;
    licence: string;
  }>;
  documentation: Record<string, string>;
  aggregation: Record<string, string | number[]>;
  limitations: string[];
  hdiRetrievedAt: string;
}

export interface AtlasData {
  observations: Observation[];
  indicators: IndicatorDefinition[];
  entities: Entity[];
  countryGeojson: GeoJSON.FeatureCollection;
  nuts2Geojson: GeoJSON.FeatureCollection;
  metadata: Metadata;
  coverage: CoverageData;
}
