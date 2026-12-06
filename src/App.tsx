import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from "react";
import * as d3 from "d3";
import { isIndicatorId, loadAtlasData, publicAsset } from "./data";
import { caidi, exceptionalEventGap, pearson, summarize } from "./statistics";
import type {
  AtlasData,
  Entity,
  IndicatorDefinition,
  IndicatorId,
  Observation,
  ObservationLevel,
} from "./types";

type Period = "latest" | "average" | `${number}`;

const domainOrder = ["Reliability", "Electricity system", "Economy", "Quality of life", "Context"];
const exceptionalGapId = "saidi_exceptional_gap" as IndicatorId;
const caidiId = "caidi" as IndicatorId;
const wholeNumber = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
const twoDecimals = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const threeDecimals = new Intl.NumberFormat("en", { maximumFractionDigits: 3 });

function isHeadlineReliability(id: IndicatorId): boolean {
  return id === "saidi_unplanned_excl_exceptional" || id === "saifi_unplanned_excl_exceptional";
}

function isDefaultObservation(row: Observation): boolean {
  return !row.flag.includes("different-definition");
}

function formatValue(value: number | null, id: IndicatorId): string {
  if (value === null || !Number.isFinite(value)) return "Not published";
  if (id.includes("saifi") || id === "caidi") return twoDecimals.format(value);
  if (id === "human_development_index") return threeDecimals.format(value);
  if (id === "gdp_per_capita_pps_nuts2" || id === "population_nuts2") return wholeNumber.format(value);
  if (id === "household_electricity_price" || id === "net_electricity_imports_share") return twoDecimals.format(value);
  return oneDecimal.format(value);
}

function formatOutageDuration(value: number): string {
  return value >= 120
    ? `${oneDecimal.format(value / 60)} hours (${wholeNumber.format(value)} minutes)`
    : `${oneDecimal.format(value)} minutes`;
}

function chartMeasureName(indicator: IndicatorDefinition): string {
  const shortNames: Partial<Record<IndicatorId, string>> = {
    saidi_unplanned_excl_exceptional: "Outage duration",
    saifi_unplanned_excl_exceptional: "Outage frequency",
    renewable_share_gross_electricity_consumption: "Renewable electricity share",
    net_electricity_imports_share: "Net electricity imports",
    electricity_use_per_person: "Electricity use per person",
    household_electricity_price: "Household electricity price",
    gdp_per_capita_pps_nuts2: "GDP per person",
    unemployment_rate_nuts2: "Unemployment rate",
    life_expectancy_at_birth_nuts2: "Life expectancy",
    at_risk_of_poverty_or_social_exclusion_nuts2: "Poverty or social exclusion risk",
    unable_to_keep_home_warm: "Unable to keep home warm",
  };
  return shortNames[indicator.id] ?? indicator.label;
}

function entityId(feature: GeoJSON.Feature, level: ObservationLevel): string {
  const property = level === "country" ? "CNTR_ID" : "NUTS_ID";
  return String(feature.properties?.[property] ?? feature.id ?? "");
}

function polygonIsInEurope(polygon: GeoJSON.Position[][]): boolean {
  const outerRing = polygon[0] ?? [];
  if (!outerRing.length) return false;
  const center = outerRing.reduce(
    (result, point) => ({ longitude: result.longitude + point[0], latitude: result.latitude + point[1] }),
    { longitude: 0, latitude: 0 },
  );
  const longitude = center.longitude / outerRing.length;
  const latitude = center.latitude / outerRing.length;
  return longitude >= -30 && longitude <= 55 && latitude >= 32 && latitude <= 72;
}

function keepEuropeanGeometry(feature: GeoJSON.Feature): GeoJSON.Feature | null {
  const geometry = feature.geometry;
  if (geometry.type === "Polygon") {
    return polygonIsInEurope(geometry.coordinates) ? feature : null;
  }
  if (geometry.type === "MultiPolygon") {
    const coordinates = geometry.coordinates.filter(polygonIsInEurope);
    return coordinates.length ? { ...feature, geometry: { ...geometry, coordinates } } : null;
  }
  return feature;
}

function visibleGeography(data: AtlasData, level: ObservationLevel): GeoJSON.FeatureCollection {
  const geojson = level === "country" ? data.countryGeojson : data.nuts2Geojson;
  return {
    ...geojson,
    features: geojson.features.flatMap((feature) => {
      if (level === "country" && entityId(feature, "country") === "RU") return [];
      const europeanFeature = keepEuropeanGeometry(feature);
      return europeanFeature ? [europeanFeature] : [];
    }),
  };
}

function mappedEntities(data: AtlasData, level: ObservationLevel): Entity[] {
  const geojson = visibleGeography(data, level);
  const mappedIds = new Set(geojson.features.map((feature) => entityId(feature, level)));
  return data.entities.filter((entity) => entity.level === level && mappedIds.has(entity.entity_id));
}

function indicatorValue(
  observations: Observation[],
  indicatorId: IndicatorId,
  entity: string,
  level: ObservationLevel,
  year: number,
): number | null {
  const row = observations.find((item) =>
    item.entity_id === entity &&
    item.level === level &&
    item.indicator_id === indicatorId &&
    item.year === year &&
    item.value !== null &&
    isDefaultObservation(item));
  return row?.value ?? null;
}

function getValueForPeriod(
  data: AtlasData,
  indicator: IndicatorDefinition,
  entity: string,
  period: Period,
  latestYear: number,
  level: ObservationLevel = indicator.level,
): number | null {
  if (period === "average" && level === "country" && isHeadlineReliability(indicator.id)) {
    const values = [2022, 2023, 2024]
      .map((year) => indicatorValue(data.observations, indicator.id, entity, level, year))
      .filter((value): value is number => value !== null);
    return values.length ? d3.mean(values) ?? null : null;
  }
  const year = period === "latest" ? latestYear : Number(period);
  return indicatorValue(data.observations, indicator.id, entity, level, year);
}

function selectMapFeature(feature: GeoJSON.Feature, level: ObservationLevel): string {
  return entityId(feature, level);
}

function GeographyToggle({
  levels,
  value,
  onChange,
}: {
  levels: ObservationLevel[];
  value: ObservationLevel;
  onChange: (level: ObservationLevel) => void;
}) {
  if (levels.length < 2) return null;
  return (
    <fieldset className="level-toggle">
      <legend>Geography</legend>
      <div className="level-toggle-options">
        {levels.map((level) => (
          <button key={level} type="button" aria-pressed={value === level}
            onClick={() => onChange(level)}>
            {level === "country" ? "Countries" : "NUTS 2 regions"}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function MapPanel({
  data,
  indicator,
  level,
  period,
  latestYear,
  selectedEntityId,
  onSelect,
}: {
  data: AtlasData;
  indicator: IndicatorDefinition;
  level: ObservationLevel;
  period: Period;
  latestYear: number;
  selectedEntityId: string | null;
  onSelect: (entityId: string) => void;
}) {
  const geojson = useMemo(() => visibleGeography(data, level), [data, level]);
  const dimensions = { width: 1200, height: 720 };
  const projection = useMemo(() => d3.geoConicConformal()
    .parallels([35, 65])
    .fitExtent([[12, 12], [dimensions.width - 12, dimensions.height - 12]], geojson), [geojson]);
  const path = useMemo(() => d3.geoPath(projection), [projection]);
  const values = geojson.features
    .map((feature) => getValueForPeriod(data, indicator, entityId(feature, level), period, latestYear, level))
    .filter((value): value is number => value !== null);
  const quantileColors = ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"];
  const outageColors = ["#e3eee0", "#b8d4b0", "#79ad7e", "#326b4d"];
  const isOutageDuration = indicator.id === "saidi_unplanned_excl_exceptional";
  const quantileColor = d3.scaleQuantile<string>().domain(values).range(quantileColors);
  const outageColor = d3.scaleThreshold<number, string>().domain([30, 90, 180]).range(outageColors);
  const oneValueOnly = values.length > 0 && values.every((value) => value === values[0]);
  const color = (value: number) => isOutageDuration
    ? outageColor(value)
    : oneValueOnly ? quantileColors[2] : quantileColor(value);
  const quantileBreaks = quantileColor.quantiles();
  const legendItems = isOutageDuration
    ? [
      { color: outageColors[0], label: "<30 min" },
      { color: outageColors[1], label: "30–<90 min" },
      { color: outageColors[2], label: "90–<180 min" },
      { color: outageColors[3], label: "180+ min" },
    ]
    : oneValueOnly
      ? [{ color: quantileColors[2], label: `All values: ${formatValue(values[0], indicator.id)}` }]
      : quantileColors.map((fill, index) => {
      const lower = index === 0 ? null : quantileBreaks[index - 1];
      const upper = index === quantileColors.length - 1 ? null : quantileBreaks[index];
      return {
        color: fill,
        label: lower === null
          ? `< ${formatValue(upper ?? null, indicator.id)}`
          : upper === null
            ? `≥ ${formatValue(lower, indicator.id)}`
            : `≥ ${formatValue(lower, indicator.id)}–<${formatValue(upper, indicator.id)}`,
      };
    });
  const orderedRecords = geojson.features.flatMap((feature) => {
    const id = entityId(feature, level);
    const value = getValueForPeriod(data, indicator, id, period, latestYear, level);
    const entity = data.entities.find((item) => item.entity_id === id && item.level === level);
    return value === null || !entity ? [] : [{ entity, value }];
  }).sort((a, b) => a.value - b.value);
  const low = orderedRecords[0];
  const high = orderedRecords[orderedRecords.length - 1];
  const middleValue = d3.median(orderedRecords, (row) => row.value) ?? null;
  const lowLabel = indicator.higher_is_better === false ? "Best" : "Lowest";
  const highLabel = indicator.higher_is_better === true ? "Best" : "Highest";

  return (
    <figure className="map-figure">
      <h3 className="map-panel-title">{indicator.label}</h3>
      <svg className="country-map-svg" viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}
        preserveAspectRatio="xMidYMid meet" role="img"
        aria-label={`${indicator.label} by ${level === "country" ? "country" : "NUTS 2 region"}`}>
        <title>{indicator.label} · {period === "average" ? "2022–2024 mean" : period === "latest" ? latestYear : period}</title>
        <g>
          {geojson.features.map((feature) => {
            const id = selectMapFeature(feature, level);
            const value = getValueForPeriod(data, indicator, id, period, latestYear, level);
            const shape = path(feature);
            const entity = data.entities.find((item) => item.entity_id === id && item.level === level);
            if (!id || !shape || !entity) return null;
            const text = `${entity.name}: ${formatValue(value, indicator.id)} ${indicator.unit}`;
            return (
              <path key={id} d={shape} fill={value === null ? "var(--map-missing)" : color(value)}
                className={`country-shape${id === selectedEntityId ? " is-selected" : ""}`}
                role="button" tabIndex={0} aria-label={text}
                onClick={() => onSelect(id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelect(id);
                  }
                }}>
                <title>{text}</title>
              </path>
            );
          })}
        </g>
      </svg>
      {orderedRecords.length > 0 && <div className="map-callouts" role="group" aria-label="Map highlights">
        <button type="button" className="map-callout" onClick={() => onSelect(low.entity.entity_id)}>
          <span>{lowLabel}</span><strong>{low.entity.name}</strong>
          <small>{isOutageDuration ? formatOutageDuration(low.value) : `${formatValue(low.value, indicator.id)} ${indicator.unit}`}</small>
        </button>
        <div className="map-callout">
          <span>Median</span><strong>Middle value</strong>
          <small>{isOutageDuration && middleValue !== null
            ? formatOutageDuration(middleValue)
            : `${formatValue(middleValue, indicator.id)} ${indicator.unit}`}</small>
        </div>
        <button type="button" className="map-callout" onClick={() => onSelect(high.entity.entity_id)}>
          <span>{highLabel}</span><strong>{high.entity.name}</strong>
          <small>{isOutageDuration ? formatOutageDuration(high.value) : `${formatValue(high.value, indicator.id)} ${indicator.unit}`}</small>
        </button>
      </div>}
      <figcaption className="map-caption">
        <span>{values.length ? `${values.length} places · ${period === "average" ? "2022–2024 mean" : period === "latest" ? latestYear : period} · ${indicator.unit}` : `No figure published for ${period === "latest" ? latestYear : period}.`}</span>
        {values.length > 0 && <div className="map-legend" aria-label="Map colour scale">
          <span className="map-legend-direction">Lower values</span>
          {legendItems.map((item, index) => <span className="map-legend-step" key={`${item.label}-${index}`}>
            <i style={{ backgroundColor: item.color }} /><small>{item.label}</small>
          </span>)}
          <span className="map-legend-direction">Higher values</span>
        </div>}
        <span className="map-credit">{level === "country"
          ? "Country boundaries · GISCO NUTS 2024 · Russia omitted for map scale"
          : "NUTS 2 boundaries · GISCO NUTS 2024"}</span>
      </figcaption>
    </figure>
  );
}

function DistributionChart({ values, label, mean, median, sd }: {
  values: number[];
  label: string;
  mean: number | null;
  median: number | null;
  sd: number | null;
}) {
  const width = 760;
  const height = 260;
  const margin = { top: 16, right: 18, bottom: 42, left: 42 };
  if (!values.length) return <p className="empty-chart">No published values for this measure and year.</p>;
  const extent = d3.extent(values) as [number, number];
  const x = d3.scaleLinear()
    .domain(extent[0] === extent[1] ? [extent[0] - 1, extent[1] + 1] : extent)
    .nice()
    .range([margin.left, width - margin.right]);
  const bins = d3.bin().domain(x.domain() as [number, number]).thresholds(Math.min(12, Math.max(3, values.length)))(values);
  const binWidth = (x.domain()[1] - x.domain()[0]) / bins.length;
  const normalCurve = mean !== null && sd !== null && sd > 0
    ? d3.range(81).map((step) => {
      const value = x.domain()[0] + (x.domain()[1] - x.domain()[0]) * step / 80;
      const expectedCount = values.length * binWidth *
        Math.exp(-0.5 * ((value - mean) / sd) ** 2) / (sd * Math.sqrt(2 * Math.PI));
      return { value, count: expectedCount };
    })
    : [];
  const maxCount = Math.max(
    1,
    d3.max(bins, (bin) => bin.length) ?? 1,
    d3.max(normalCurve, (point) => point.count) ?? 0,
  );
  const y = d3.scaleLinear().domain([0, maxCount * 1.12])
    .range([height - margin.bottom, margin.top]);
  const curve = d3.line<{ value: number; count: number }>()
    .x((point) => x(point.value))
    .y((point) => y(point.count));
  return (
    <svg className="chart-svg distribution-svg" viewBox={`0 0 ${width} ${height}`} role="img"
      aria-label={`${label} histogram for ${values.length} places, with the average, middle value${normalCurve.length ? " and a normal-curve reference" : ""}`}>
      <title>Each bar counts places in a value range. The curve is a normal-distribution reference, not a test of the data.</title>
      {bins.map((bin, index) => (
        <rect key={`${bin.x0}-${bin.x1}-${index}`} x={x(bin.x0 ?? 0) + 1} y={y(bin.length)}
          width={Math.max(0, x(bin.x1 ?? 0) - x(bin.x0 ?? 0) - 2)}
          height={height - margin.bottom - y(bin.length)} fill="var(--chart-bar)" />
      ))}
      {y.ticks(4).map((tick) => (
        <g key={tick} transform={`translate(0,${y(tick)})`} fill="currentColor">
          <line x1={margin.left} x2={width - margin.right} stroke="currentColor" strokeOpacity=".15" />
          <text x={margin.left - 8} y="4" textAnchor="end" fontFamily="IBM Plex Mono, monospace" fontSize="12">{tick}</text>
        </g>
      ))}
      {normalCurve.length > 0 && <path d={curve(normalCurve) ?? ""} className="normal-curve" />}
      {mean !== null && <line x1={x(mean)} x2={x(mean)} y1={margin.top} y2={height - margin.bottom}
        className="average-marker" />}
      {median !== null && <line x1={x(median)} x2={x(median)} y1={margin.top} y2={height - margin.bottom}
        className="middle-marker" />}
      <g transform={`translate(0,${height - margin.bottom})`}
        fontFamily="IBM Plex Mono, monospace" fontSize="12" fill="currentColor">
        {x.ticks(6).map((tick) => (
          <g key={tick} transform={`translate(${x(tick)},0)`}>
            <line y2="5" stroke="currentColor" />
            <text y="20" textAnchor="middle">{tick}</text>
          </g>
        ))}
      </g>
    </svg>
  );
}

function ScatterChart({ rows, xLabel, yLabel }: {
  rows: Array<{ name: string; x: number; y: number }>;
  xLabel: string;
  yLabel: string;
}) {
  if (!rows.length) return <p className="empty-chart">No places have values for both selected measures in this year.</p>;
  const width = 760;
  const height = 360;
  const margin = { top: 20, right: 24, bottom: 68, left: 68 };
  const xExtent = d3.extent(rows, (row) => row.x) as [number, number];
  const yExtent = d3.extent(rows, (row) => row.y) as [number, number];
  const x = d3.scaleLinear()
    .domain(xExtent[0] === xExtent[1] ? [xExtent[0] - 1, xExtent[1] + 1] : xExtent).nice()
    .range([margin.left, width - margin.right]);
  const y = d3.scaleLinear()
    .domain(yExtent[0] === yExtent[1] ? [yExtent[0] - 1, yExtent[1] + 1] : yExtent).nice()
    .range([height - margin.bottom, margin.top]);
  return (
    <svg className="chart-svg scatter-svg" viewBox={`0 0 ${width} ${height}`} role="img"
      aria-label={`Scatter plot comparing ${xLabel} and ${yLabel} for ${rows.length} places`}>
      <title>Each dot represents one place. Hover over or focus a dot to see its name and values.</title>
      {y.ticks(5).map((tick) => (
        <g key={tick} transform={`translate(0,${y(tick)})`}>
          <line x1={margin.left} x2={width - margin.right} stroke="currentColor" strokeOpacity=".15" />
          <text x={margin.left - 9} y="4" textAnchor="end" fontFamily="IBM Plex Mono, monospace"
            fontSize="12" fill="currentColor">{oneDecimal.format(tick)}</text>
        </g>
      ))}
      {x.ticks(6).map((tick) => (
        <g key={tick} transform={`translate(${x(tick)},${height - margin.bottom})`}>
          <line y2="5" stroke="currentColor" />
          <text y="20" textAnchor="middle" fontFamily="IBM Plex Mono, monospace"
            fontSize="12" fill="currentColor">{oneDecimal.format(tick)}</text>
        </g>
      ))}
      {rows.map((row) => (
        <circle key={row.name} cx={x(row.x)} cy={y(row.y)} r="5"
          fill="var(--chart-bar)" stroke="var(--paper)" strokeWidth="1.5" tabIndex={0}
          aria-label={`${row.name}: ${xLabel} ${oneDecimal.format(row.x)}, ${yLabel} ${oneDecimal.format(row.y)}`}>
          <title>{row.name} · {xLabel}: {oneDecimal.format(row.x)} · {yLabel}: {oneDecimal.format(row.y)}</title>
        </circle>
      ))}
      <text x={(margin.left + width - margin.right) / 2} y={height - 13} textAnchor="middle"
        fontFamily="Source Sans 3, sans-serif" fontSize="14" fill="currentColor">{xLabel}</text>
      <text transform={`translate(18,${(margin.top + height - margin.bottom) / 2}) rotate(-90)`}
        textAnchor="middle" fontFamily="Source Sans 3, sans-serif" fontSize="14" fill="currentColor">{yLabel}</text>
    </svg>
  );
}

function RankedBarChart({ rows, label }: {
  rows: Array<{ name: string; value: number }>;
  label: string;
}) {
  if (!rows.length) return <p className="empty-chart">No published values are available for this comparison.</p>;
  const width = 760;
  const rowHeight = 28;
  const height = rows.length * rowHeight + 20;
  const labelWidth = 160;
  const min = Math.min(0, ...rows.map((row) => row.value));
  const max = Math.max(1, ...rows.map((row) => row.value));
  const x = d3.scaleLinear().domain([min, max]).range([labelWidth, width - 58]);
  const baseline = x(0);
  return (
    <svg className="chart-svg" viewBox={`0 0 ${width} ${height}`}
      role="img" aria-label={`${label} ranked values for ${rows.length} places`}>
      {rows.map((row, index) => {
        const y = index * rowHeight + 5;
        const endpoint = x(row.value);
        const barX = Math.min(baseline, endpoint);
        const barWidth = Math.abs(endpoint - baseline);
        const textX = row.value < 0 ? barX - 6 : endpoint + 6;
        return <g key={row.name}>
          <text x={labelWidth - 8} y={y + 16} textAnchor="end" fontFamily="Source Sans 3, sans-serif" fontSize="14" fill="currentColor">{row.name}</text>
          <rect x={barX} y={y + 3} width={barWidth} height="16" fill="#205744" />
          <text x={textX} y={y + 16} textAnchor={row.value < 0 ? "end" : "start"}
            fontFamily="IBM Plex Mono, monospace" fontSize="12" fill="currentColor">{oneDecimal.format(row.value)}</text>
        </g>;
      })}
    </svg>
  );
}

function ExceptionalGapChart({ rows }: { rows: Array<{ name: string; value: number }> }) {
  return <RankedBarChart rows={rows} label="Exceptional-event SAIDI difference" />;
}

function AnnualTrendChart({ rows, label, unit }: {
  rows: Array<{ year: number; value: number }>;
  label: string;
  unit: string;
}) {
  if (!rows.length) return <p className="empty-chart">No published values for this place and measure.</p>;
  const width = 760;
  const height = 300;
  const margin = { top: 24, right: 180, bottom: 46, left: 56 };
  const x = d3.scaleLinear()
    .domain(d3.extent(rows, (row) => row.year) as [number, number])
    .range([margin.left, width - margin.right]);
  const valueExtent = d3.extent(rows, (row) => row.value) as [number, number];
  const y = d3.scaleLinear()
    .domain(valueExtent[0] === valueExtent[1] ? [valueExtent[0] - 1, valueExtent[1] + 1] : valueExtent)
    .nice()
    .range([height - margin.bottom, margin.top]);
  const line = d3.line<{ year: number; value: number }>()
    .x((row) => x(row.year))
    .y((row) => y(row.value));
  const latest = rows[rows.length - 1];
  return (
    <div className="analysis-chart-scroll">
      <svg className="chart-svg" viewBox={`0 0 ${width} ${height}`} role="img"
        aria-label={`${label} by year for the selected place, ${rows.length} reported years`}>
        {y.ticks(4).map((tick) => (
          <g key={tick} transform={`translate(0,${y(tick)})`}>
            <line x1={margin.left} x2={width - margin.right} stroke="currentColor" strokeOpacity=".15" />
            <text x={margin.left - 8} y="4" textAnchor="end" fontFamily="IBM Plex Mono, monospace" fontSize="12" fill="currentColor">{oneDecimal.format(tick)}</text>
          </g>
        ))}
        <path d={line(rows) ?? ""} fill="none" stroke="#205744" strokeWidth="3" />
        {rows.map((row) => (
          <g key={row.year}>
            <circle cx={x(row.year)} cy={y(row.value)} r="5" fill="#205744" />
            <text x={x(row.year)} y={height - margin.bottom + 22} textAnchor="middle"
              fontFamily="IBM Plex Mono, monospace" fontSize="12" fill="currentColor">{row.year}</text>
          </g>
        ))}
        <text x={x(latest.year) + 10} y={y(latest.value) + 4} fontFamily="Source Sans 3, sans-serif"
          fontSize="14" fill="currentColor">{oneDecimal.format(latest.value)} {unit}</text>
      </svg>
    </div>
  );
}

function CoverageChart({ rows }: {
  rows: Array<{
    label: string;
    nValue: number;
    nMissing: number;
    nDifferentDefinition: number;
    nExpected: number;
  }>;
}) {
  if (!rows.length) return <p className="empty-chart">No coverage counts are available.</p>;
  const width = 980;
  const rowHeight = 34;
  const height = rows.length * rowHeight + 48;
  const left = 300;
  const barWidth = 480;
  const max = Math.max(1, ...rows.map((row) => row.nExpected));
  const x = d3.scaleLinear().domain([0, max]).range([0, barWidth]);
  return (
    <div className="analysis-chart-scroll">
      <svg className="chart-svg" viewBox={`0 0 ${width} ${height}`}
        role="img" aria-label={`Reported, missing, and different-definition counts for ${rows.length} measures`}>
        <text x={left} y="16" fontFamily="IBM Plex Mono, monospace" fontSize="12" fill="currentColor">Reported</text>
        <text x={left + 120} y="16" fontFamily="IBM Plex Mono, monospace" fontSize="12" fill="currentColor">Different basis</text>
        <text x={left + 270} y="16" fontFamily="IBM Plex Mono, monospace" fontSize="12" fill="currentColor">Missing</text>
        {rows.map((row, index) => {
          const y = index * rowHeight + 27;
          const valueWidth = x(row.nValue);
          const differentWidth = x(row.nDifferentDefinition);
          const missingWidth = x(row.nMissing);
          return <g key={row.label}>
            <text x={left - 10} y={y + 15} textAnchor="end" fontFamily="Source Sans 3, sans-serif"
              fontSize="14" fill="currentColor">{row.label}</text>
            <rect x={left} y={y} width={valueWidth} height="20" fill="#205744" />
            <rect x={left + valueWidth} y={y} width={differentWidth} height="20" fill="#b78137" />
            <rect x={left + valueWidth + differentWidth} y={y} width={missingWidth} height="20" fill="#c9cec5" />
            <text x={left + barWidth + 12} y={y + 15} fontFamily="IBM Plex Mono, monospace"
              fontSize="12" fill="currentColor">{row.nValue}/{row.nExpected}</text>
          </g>;
        })}
      </svg>
    </div>
  );
}

function createDerivedRows(data: AtlasData, entity: Entity): Array<{ id: IndicatorId; year: number; value: number }> {
  const years = [...new Set(data.observations
    .filter((row) => row.entity_id === entity.entity_id && row.level === entity.level)
    .map((row) => row.year))];
  const result: Array<{ id: IndicatorId; year: number; value: number }> = [];
  if (entity.level !== "country") return result;
  for (const year of years) {
    const saidi = indicatorValue(data.observations, "saidi_unplanned_excl_exceptional", entity.entity_id, "country", year);
    const saifi = indicatorValue(data.observations, "saifi_unplanned_excl_exceptional", entity.entity_id, "country", year);
    const saidiWithExceptional = indicatorValue(data.observations, "saidi_unplanned_incl_exceptional", entity.entity_id, "country", year);
    const durationPerInterruption = caidi(saidi, saifi);
    if (durationPerInterruption !== null) result.push({ id: caidiId, year, value: durationPerInterruption });
    const gap = exceptionalEventGap(saidiWithExceptional, saidi);
    if (gap !== null) result.push({ id: exceptionalGapId, year, value: gap });
  }
  return result;
}

function App() {
  const [data, setData] = useState<AtlasData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [activeTab, setActiveTab] = useState<"atlas" | "analysis">(() =>
    new URLSearchParams(location.search).get("view") === "analysis" ? "analysis" : "atlas");
  const [indicatorId, setIndicatorId] = useState<IndicatorId>(() => {
    const requestedIndicator = new URLSearchParams(location.search).get("indicator");
    return isIndicatorId(requestedIndicator) ? requestedIndicator : "saidi_unplanned_excl_exceptional";
  });
  const [comparisonIndicatorId, setComparisonIndicatorId] = useState<IndicatorId>("saifi_unplanned_excl_exceptional");
  const [period, setPeriod] = useState<Period>("latest");
  const [selectedLevel, setSelectedLevel] = useState<ObservationLevel | null>(null);
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(() =>
    new URLSearchParams(location.search).get("geo"));

  useEffect(() => {
    loadAtlasData().then(setData).catch((error: unknown) => {
      setLoadError(error instanceof Error ? error.message : "The atlas data could not be loaded.");
    });
  }, []);

  useEffect(() => {
    const panel = document.getElementById(`panel-${activeTab}`);
    if (!panel) return;
    const sections = [...panel.querySelectorAll<HTMLElement>(".story-section")];
    document.documentElement.classList.add("motion-ready");
    const revealAll = () => sections.forEach((section) => section.classList.add("is-visible"));
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) {
      revealAll();
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    sections.forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, [activeTab]);

  const indicator = data?.indicators.find((item) => item.id === indicatorId);
  const mapIndicators = data?.indicators.filter((item) => item.map_enabled) ?? [];
  const groupedIndicators = useMemo(() => [
    { domain: "Grid reliability", indicators: mapIndicators.filter((item) => item.domain === "Reliability") },
    { domain: "Energy & costs", indicators: mapIndicators.filter((item) => item.domain === "Electricity system") },
    { domain: "Living standards", indicators: mapIndicators.filter((item) => item.domain === "Economy" || item.domain === "Quality of life") },
    { domain: "Regional context", indicators: mapIndicators.filter((item) => item.domain === "Context") },
  ].filter((group) => group.indicators.length > 0), [mapIndicators]);
  const availableLevels = useMemo(() => {
    if (!data || !indicator) return [];
    const candidates: ObservationLevel[] = ["country", "nuts2"];
    return candidates.filter((candidate) => {
      const entities = new Set(mappedEntities(data, candidate).map((entity) => entity.entity_id));
      return data.observations.some((row) =>
        entities.has(row.entity_id) &&
        row.indicator_id === indicator.id && row.level === candidate &&
        row.value !== null && isDefaultObservation(row));
    });
  }, [data, indicator]);
  const level = indicator
    ? availableLevels.includes(selectedLevel ?? indicator.level)
      ? selectedLevel ?? indicator.level
      : availableLevels[0] ?? indicator.level
    : "country";
  const latestYear = useMemo(() => {
    if (!data || !indicator) return 0;
    const entities = new Set(mappedEntities(data, level).map((entity) => entity.entity_id));
    return Math.max(0, ...data.observations
      .filter((row) => entities.has(row.entity_id) && row.indicator_id === indicator.id && row.level === level && row.value !== null && isDefaultObservation(row))
      .map((row) => row.year));
  }, [data, indicator, level]);
  const availableYears = useMemo(() => {
    if (!data || !indicator) return [];
    const entities = new Set(mappedEntities(data, level).map((entity) => entity.entity_id));
    return [...new Set(data.observations
      .filter((row) => entities.has(row.entity_id) && row.indicator_id === indicator.id && row.level === level && row.value !== null && isDefaultObservation(row))
      .map((row) => row.year))]
      .sort((a, b) => b - a);
  }, [data, indicator, level]);
  const selectedEntity = useMemo(() => {
    if (!data || !selectedEntityId) return null;
    return data.entities.find((item) => item.entity_id === selectedEntityId && item.level === level) ?? null;
  }, [data, selectedEntityId, level]);
  useEffect(() => {
    if (!data || !selectedEntityId) return;
    const entity = data.entities.find((item) => item.entity_id === selectedEntityId);
    if (entity && entity.level !== level) setSelectedEntityId(null);
  }, [data, selectedEntityId, level]);
  const profileEntities = useMemo(() => {
    if (!data || !indicator) return [];
    return mappedEntities(data, level).sort((a, b) => a.name.localeCompare(b.name));
  }, [data, indicator, level]);
  const mapValues = useMemo(() => {
    if (!data || !indicator) return [];
    return mappedEntities(data, level)
      .map((entity) => getValueForPeriod(data, indicator, entity.entity_id, period, latestYear, level))
      .filter((value): value is number => value !== null);
  }, [data, indicator, level, period, latestYear]);
  const summary = useMemo(() => summarize(mapValues), [mapValues]);
  const comparisonIndicators = useMemo(() => {
    if (!data || !indicator) return [];
    return data.indicators.filter((item) =>
      item.map_enabled &&
      item.level === level &&
      item.id !== indicator.id &&
      (period !== "average" || isHeadlineReliability(item.id)));
  }, [data, indicator, level, period]);
  useEffect(() => {
    if (comparisonIndicators.length && !comparisonIndicators.some((item) => item.id === comparisonIndicatorId)) {
      setComparisonIndicatorId(comparisonIndicators[0].id);
    }
  }, [comparisonIndicators, comparisonIndicatorId]);
  const comparisonIndicator = comparisonIndicators.find((item) => item.id === comparisonIndicatorId);
  const comparisonLatestYear = useMemo(() => {
    if (!data || !indicator || !comparisonIndicator) return 0;
    const entities = mappedEntities(data, level);
    const years = [...new Set(data.observations
      .filter((row) => row.level === level &&
        (row.indicator_id === indicator.id || row.indicator_id === comparisonIndicator.id))
      .map((row) => row.year))]
      .sort((a, b) => b - a);
    return years.find((year) => entities.some((entity) =>
      indicatorValue(data.observations, indicator.id, entity.entity_id, level, year) !== null &&
      indicatorValue(data.observations, comparisonIndicator.id, entity.entity_id, level, year) !== null)) ?? 0;
  }, [data, indicator, comparisonIndicator, level]);
  const comparisonRows = useMemo(() => {
    if (!data || !indicator || !comparisonIndicator) return [];
    const commonYear = period === "latest" ? comparisonLatestYear : latestYear;
    return mappedEntities(data, level).flatMap((entity) => {
      const x = getValueForPeriod(data, indicator, entity.entity_id, period === "latest" ? String(commonYear) as Period : period, latestYear, level);
      const y = getValueForPeriod(data, comparisonIndicator, entity.entity_id, period === "latest" ? String(commonYear) as Period : period, latestYear, level);
      return x === null || y === null ? [] : [{ name: entity.name, x, y }];
    });
  }, [data, indicator, comparisonIndicator, level, period, latestYear, comparisonLatestYear]);
  const comparisonStrength = useMemo(() =>
    pearson(comparisonRows.map((row) => row.x), comparisonRows.map((row) => row.y)),
  [comparisonRows]);
  const mapExtremes = useMemo(() => {
    if (!data || !indicator || !mapValues.length) return null;
    const records = mappedEntities(data, level).flatMap((entity) => {
      const value = getValueForPeriod(data, indicator, entity.entity_id, period, latestYear, level);
      return value === null ? [] : [{ entity, value }];
    });
    const low = records.reduce((result, record) => record.value < result.value ? record : result);
    const high = records.reduce((result, record) => record.value > result.value ? record : result);
    return { low, high, count: records.length, total: mappedEntities(data, level).length };
  }, [data, indicator, level, mapValues, period, latestYear]);
  const exceptionalGapSeries = useMemo(() => {
    if (!data) return { year: null as number | null, rows: [] as Array<{ name: string; value: number }> };
    for (const year of [2024, 2023, 2022, 2021, 2020, 2019]) {
      const rows = data.entities
        .filter((entity) => entity.level === "country")
        .flatMap((entity) => {
          const withEvents = indicatorValue(data.observations, "saidi_unplanned_incl_exceptional", entity.entity_id, "country", year);
          const withoutEvents = indicatorValue(data.observations, "saidi_unplanned_excl_exceptional", entity.entity_id, "country", year);
          const value = exceptionalEventGap(withEvents, withoutEvents);
          return value === null ? [] : [{ name: entity.name, value }];
        })
        .sort((a, b) => b.value - a.value)
        .slice(0, 12);
      if (rows.length) return { year, rows };
    }
    return { year: null, rows: [] as Array<{ name: string; value: number }> };
  }, [data]);
  const rankedValues = useMemo(() => {
    if (!data || !indicator) return [];
    return mappedEntities(data, level)
      .flatMap((entity) => {
        const value = getValueForPeriod(data, indicator, entity.entity_id, period, latestYear, level);
        return value === null ? [] : [{ name: entity.name, value }];
      })
      .sort((a, b) => b.value - a.value)
      .slice(0, 10);
  }, [data, indicator, level, period, latestYear]);
  const selectEntity = useCallback((entityId: string) => {
    setSelectedEntityId(entityId);
    setActiveTab("analysis");
  }, []);

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" || (event.key === "ArrowLeft" && activeTab === "analysis")
      ? "atlas"
      : event.key === "End" || (event.key === "ArrowRight" && activeTab === "atlas")
        ? "analysis"
        : activeTab;
    setActiveTab(next);
    window.requestAnimationFrame(() => document.getElementById(`tab-${next}`)?.focus());
  }

  useEffect(() => {
    if (!data || !indicator) return;
    const url = new URL(location.href);
    url.searchParams.set("indicator", indicator.id);
    url.searchParams.set("view", activeTab);
    if (selectedEntityId) url.searchParams.set("geo", selectedEntityId);
    else url.searchParams.delete("geo");
    history.replaceState(null, "", url);
  }, [data, indicator, activeTab, selectedEntityId]);

  useEffect(() => {
    if (indicator && !availableYears.includes(Number(period)) && period !== "latest" && period !== "average") {
      setPeriod("latest");
    }
  }, [availableYears, indicator, period]);

  const currentEntity = selectedEntity;
  const entityObservations = useMemo(() => {
    if (!data || !currentEntity) return [];
    return data.observations.filter((row) =>
      row.entity_id === currentEntity.entity_id && row.level === currentEntity.level && row.value !== null);
  }, [data, currentEntity]);
  const trendRows = useMemo(() => {
    if (!currentEntity || !indicator) return [];
    return entityObservations
      .filter((row) => row.indicator_id === indicator.id && row.value !== null && isDefaultObservation(row))
      .flatMap((row) => row.value === null ? [] : [{ year: row.year, value: row.value }])
      .sort((a, b) => a.year - b.year);
  }, [currentEntity, indicator, entityObservations]);
  const profileIndicators = useMemo(() => {
    if (!data || !currentEntity) return [];
    return data.indicators.filter((item) => {
      if (item.id === "human_development_index") {
        return currentEntity.level === "country" &&
          entityObservations.some((row) => row.indicator_id === item.id);
      }
      if (item.derived || item.map_enabled) {
        return entityObservations.some((row) => row.indicator_id === item.id) ||
          (item.id === "caidi" || item.id === exceptionalGapId) && currentEntity.level === "country";
      }
      return false;
    });
  }, [data, currentEntity, entityObservations]);
  const derivedRows = useMemo(
    () => data && currentEntity ? createDerivedRows(data, currentEntity) : [],
    [data, currentEntity],
  );
  const coverageRows = data ? Object.entries(data.coverage.allIndicators) : [];
  const coverageChartRows = useMemo(() => {
    if (!data) return [];
    return data.indicators
      .filter((item) => item.map_enabled)
      .flatMap((item) => {
        const summary = data.coverage.allIndicators[item.id];
        return summary ? [{
          label: item.label,
          nValue: summary.nValue,
          nMissing: summary.nMissing,
          nDifferentDefinition: summary.nDifferentDefinition,
          nExpected: summary.nExpected,
        }] : [];
      })
      .sort((a, b) => a.nValue / Math.max(1, a.nExpected) - b.nValue / Math.max(1, b.nExpected));
  }, [data]);
  const coverageTotals = useMemo(() => coverageChartRows.reduce((total, row) => ({
    values: total.values + row.nValue,
    expected: total.expected + row.nExpected,
  }), { values: 0, expected: 0 }), [coverageChartRows]);
  const sources = data ? [
    ...data.indicators.map((item) => ({ name: item.source_name, url: item.source })),
    { name: "CEER continuity-indicator comparability note", url: "https://ceer.eu/wp-content/uploads/2024/04/C19-EQS-95-03b_CEER-note-on-comparability-of-continuity-indicators.pdf" },
    { name: "Eurostat Statistics API documentation", url: data.metadata.documentation.eurostatApi },
    { name: "Eurostat GISCO boundaries and licence", url: data.metadata.documentation.nutsBoundariesLicence },
    { name: "Eurostat copyright and reuse", url: "https://ec.europa.eu/eurostat/about-us/policies/copyright" },
  ].filter((source, index, list) => list.findIndex((entry) => entry.url === source.url) === index) : [];

  return (
    <main className="publication">
      <header className="masthead">
        <a className="wordmark" href="#home">
          <span className="wordmark-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32"><path d="M5 22.5 12 15l5 4 10-11" /><path d="M20 8h7v7" /><circle cx="5" cy="22.5" r="2" /><circle cx="12" cy="15" r="2" /><circle cx="17" cy="19" r="2" /></svg>
          </span>
          <span className="wordmark-name">The Reliability Gap Atlas <span>Europe</span></span>
        </a>
        <nav className="main-nav" aria-label="Page navigation">
          <div className="tab-list" role="tablist" aria-label="Atlas views">
            <button role="tab" id="tab-atlas" aria-selected={activeTab === "atlas"} aria-controls="panel-atlas"
              tabIndex={activeTab === "atlas" ? 0 : -1} onClick={() => setActiveTab("atlas")}
              onKeyDown={handleTabKeyDown}>Map & introductions</button>
            <button role="tab" id="tab-analysis" aria-selected={activeTab === "analysis"} aria-controls="panel-analysis"
              tabIndex={activeTab === "analysis" ? 0 : -1} onClick={() => setActiveTab("analysis")}
              onKeyDown={handleTabKeyDown}>Data analysis</button>
          </div>
        </nav>
      </header>

      <div id="panel-atlas" className="tab-panel" role="tabpanel" aria-labelledby="tab-atlas" hidden={activeTab !== "atlas"}>
        <section className="opening" id="home">
          <p className="kicker">Europe · electricity reliability · living standards</p>
          <div className="opening-layout">
            <div className="opening-copy-block">
              <h1>Where power cuts and living standards meet.</h1>
              <p className="opening-copy">
                {data && indicator && mapExtremes
                  ? indicator.id === "saidi_unplanned_excl_exceptional" && level === "country"
                    ? <>{period === "average" ? "Across 2022–2024" : `In ${period === "latest" ? latestYear : period}`}, customers in {mapExtremes.low.entity.name} experienced an average of just <strong>{formatOutageDuration(mapExtremes.low.value)}</strong> without power from unplanned outages; in {mapExtremes.high.entity.name}, it was <strong>{formatOutageDuration(mapExtremes.high.value)}</strong>. Published figures cover {mapExtremes.count} of {mapExtremes.total} countries.</>
                    : <>{period === "average" ? "Across 2022–2024" : `In ${period === "latest" ? latestYear : period}`}, {indicator.label} was lowest in {mapExtremes.low.entity.name} at <strong>{formatValue(mapExtremes.low.value, indicator.id)} {indicator.unit}</strong> and highest in {mapExtremes.high.entity.name} at <strong>{formatValue(mapExtremes.high.value, indicator.id)} {indicator.unit}</strong>. Figures cover {mapExtremes.count} of {mapExtremes.total} {level === "country" ? "countries" : "regions"}.</>
                  : "Published country and regional figures, with gaps left visible."}
              </p>
              <a className="text-link" href="#atlas">Explore the map <span aria-hidden="true">↓</span></a>
            </div>
            <figure className="editorial-photo opener-photo">
              <img src={publicAsset("images/power-grid-lines.webp")}
                srcSet={`${publicAsset("images/power-grid-lines-480.webp")} 480w, ${publicAsset("images/power-grid-lines.webp")} 1200w`}
                sizes="(max-width: 680px) calc(100vw - 36px), 50vw"
                alt="High-voltage power lines cross flat farmland beneath a bright sky."
                width="1200" height="675" loading="eager" />
              <span className="hero-image-index" aria-hidden="true">
                <svg viewBox="0 0 52 52"><path d="M8 37 19 25l8 6 17-20M34 11h10v10" /><circle cx="8" cy="37" r="3" /><circle cx="19" cy="25" r="3" /><circle cx="27" cy="31" r="3" /></svg>
                <span>EUROPEAN POWER<br />SYSTEMS · FIELD ATLAS</span>
              </span>
            </figure>
          </div>
          <div className="atlas-imprint" role="group" aria-label="Atlas at a glance">
            <div className="imprint-heading"><span>At a glance</span><strong>A continent, in context.</strong></div>
            <div className="imprint-stat"><strong>48</strong><span>countries in scope</span></div>
            <div className="imprint-stat"><strong>{data ? mapIndicators.length : "—"}</strong><span>measures to explore</span></div>
            <div className="imprint-stat"><strong>02</strong><span>geographic scales</span></div>
            <svg className="imprint-art" viewBox="0 0 180 72" aria-hidden="true">
              <path d="M0 54 28 54 45 26 67 26 83 48 109 48 127 14 150 14 180 38" />
              <path d="M0 65 34 65 53 38 72 38 91 59 119 59 139 26 158 26 180 48" />
              <circle cx="45" cy="26" r="3" /><circle cx="83" cy="48" r="3" /><circle cx="127" cy="14" r="3" /><circle cx="150" cy="14" r="3" />
            </svg>
          </div>
        </section>

        <section className="story-section atlas-section" id="atlas">
          <div className="section-intro">
            <p className="plate-label">Plate 1 · Geographic patterns</p>
            <h2>Choose a measure and a year.</h2>
            <p>Grey regions have no value in the selected year. Click a country or NUTS 2 region to open its record.</p>
          </div>
          {loadError
            ? <p className="data-error" role="alert">{loadError}</p>
            : data && indicator
              ? <div className="atlas-layout">
                  <aside className="atlas-sidebar">
                    <label htmlFor="indicator">Map measure</label>
                    <select id="indicator" value={indicator.id}
                      onChange={(event) => {
                        setIndicatorId(event.target.value as IndicatorId);
                        setPeriod("latest");
                      }}>
                      {groupedIndicators.map((group) => (
                        <optgroup key={group.domain} label={group.domain}>
                          {group.indicators.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                        </optgroup>
                      ))}
                    </select>
                    <GeographyToggle levels={availableLevels} value={level}
                      onChange={(nextLevel) => {
                        setSelectedLevel(nextLevel);
                        setSelectedEntityId(null);
                      }} />
                    <label htmlFor="period">Reference year</label>
                    <select id="period" value={period} onChange={(event) => setPeriod(event.target.value as Period)}>
                      <option value="latest">Latest published year ({latestYear || "not available"})</option>
                      {availableYears.map((year) => <option key={year} value={year}>{year}</option>)}
                      {isHeadlineReliability(indicator.id) && <option value="average">2022–2024 mean</option>}
                    </select>
                    <p className="side-note">
                      {indicator.definition}
                      {level === "country" && indicator.level === "nuts2" &&
                        <span className="unit-note">Country values are population-weighted means of available NUTS 2 values; regional coverage can be partial.</span>}
                      <span className="unit-note">Unit: {indicator.unit}</span>
                    </p>
                    <a className="download-link" href={publicAsset("data/observations.csv")} download="europe-reliability-gap-atlas-observations.csv">
                      Download tidy data <span aria-hidden="true">↓</span>
                    </a>
                  </aside>
                  <MapPanel data={data} indicator={indicator} level={level} period={period} latestYear={latestYear}
                    selectedEntityId={selectedEntityId} onSelect={selectEntity} />
                </div>
              : <p className="loading-copy" aria-live="polite">Loading the source observations…</p>}
        </section>

        <section className="story-section read-section" id="reading-map">
          <div className="read-copy">
            <div className="section-intro">
              <p className="plate-label">Reading the map</p>
              <h2>How to read this atlas</h2>
            </div>
            <div className="read-items">
              <article className="read-item">
                <span className="reading-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><path d="M4 4h16v16H4zM4 9h16M9 4v16M15 4v16" /></svg>
                </span>
                <div><h3>Country-level grid data</h3><p>Reliability and energy-system figures are reported for countries.</p></div>
              </article>
              <article className="read-item">
                <span className="reading-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" /></svg>
                </span>
                <div><h3>Regional living standards</h3><p>Economy and quality-of-life data can be shown for NUTS 2 regions. Country summaries use available regional figures and population weights; the two levels are not combined.</p></div>
              </article>
              <article className="read-item">
                <span className="reading-icon missing-icon" aria-hidden="true">—</span>
                <div><h3>Grey means no reported data</h3><p>Missing figures stay missing; colour scales are specific to each map.</p></div>
              </article>
            </div>
          </div>
          <figure className="editorial-photo village-photo">
            <img src={publicAsset("images/village-power-lines.webp")}
              srcSet={`${publicAsset("images/village-power-lines-480.webp")} 480w, ${publicAsset("images/village-power-lines.webp")} 1024w`}
              sizes="(max-width: 680px) calc(100vw - 36px), 45vw"
              alt="A rural village street beneath overhead power lines, with a stork nest on a utility pole."
              width="1024" height="680" loading="lazy" />
            <figcaption className="village-caption">
              <span>Explore the deeper patterns behind the map.</span>
              <a href="?indicator=saidi_unplanned_excl_exceptional&view=analysis"
                onClick={(event) => {
                  event.preventDefault();
                  setIndicatorId("saidi_unplanned_excl_exceptional");
                  setPeriod("latest");
                  setSelectedLevel(null);
                  setSelectedEntityId(null);
                  setActiveTab("analysis");
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}>
                Explore the deep-dive charts <span aria-hidden="true">→</span>
              </a>
            </figcaption>
          </figure>
        </section>
      </div>

      <div id="panel-analysis" className="tab-panel" role="tabpanel" aria-labelledby="tab-analysis" hidden={activeTab !== "analysis"}>
        <div className="analysis-dock">
          <nav className="analysis-contents" aria-label="Data analysis contents">
            <a href="#analysis-distribution">How values vary</a>
            <a href="#analysis-relationship">Compare measures</a>
            <a href="#analysis-ranking">Places</a>
            <a href="#analysis-trend">Over time</a>
            <a href="#analysis-events">Extra context</a>
            <a href="#analysis-coverage">Data gaps</a>
            <a href="#method">Method</a>
          </nav>
          {data && indicator && <div className="analysis-controlbar">
            <div>
              <label htmlFor="analysis-indicator">Measure</label>
              <select id="analysis-indicator" value={indicator.id}
                onChange={(event) => {
                  setIndicatorId(event.target.value as IndicatorId);
                  setPeriod("latest");
                }}>
                {groupedIndicators.map((group) => (
                  <optgroup key={group.domain} label={group.domain}>
                    {group.indicators.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                  </optgroup>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="analysis-period">Year</label>
              <select id="analysis-period" value={period} onChange={(event) => setPeriod(event.target.value as Period)}>
                <option value="latest">Latest ({latestYear || "n/a"})</option>
                {availableYears.map((year) => <option key={year} value={year}>{year}</option>)}
                {isHeadlineReliability(indicator.id) && <option value="average">2022–2024 average</option>}
              </select>
            </div>
            <div>
              <label htmlFor="analysis-entity">Place for yearly chart</label>
              <select id="analysis-entity" value={selectedEntityId ?? ""}
                onChange={(event) => setSelectedEntityId(event.target.value || null)}>
                <option value="">Choose a place</option>
                {profileEntities.map((entity) =>
                  <option key={entity.entity_id} value={entity.entity_id}>{entity.name}</option>)}
              </select>
            </div>
            <GeographyToggle levels={availableLevels} value={level}
              onChange={(nextLevel) => {
                setSelectedLevel(nextLevel);
                setSelectedEntityId(null);
              }} />
          </div>}
        </div>

        {data && indicator && <section className="analysis-overview" aria-labelledby="analysis-overview-title">
          <p className="plate-label">A quick read</p>
          <h2 id="analysis-overview-title">{indicator.label}</h2>
          <p className="analysis-overview-copy">
            {period === "average" ? "2022–2024 average" : period === "latest" ? `${latestYear || "Latest"} (most recent year)` : period}
            {` · ${level === "country" ? "countries" : "NUTS 2 regions"} · ${indicator.unit}`}
          </p>
          <div className="analysis-summary-grid">
            <div><strong>{mapValues.length}{mapExtremes ? ` of ${mapExtremes.total}` : ""}</strong><span>places with a reported value</span></div>
            <div><strong>{formatValue(summary.mean, indicator.id)}{summary.mean === null ? "" : ` ${indicator.unit}`}</strong><span>average across reported places</span></div>
            <div><strong>{formatValue(summary.median, indicator.id)}{summary.median === null ? "" : ` ${indicator.unit}`}</strong><span>middle value: half are above, half below</span></div>
            <div><strong>{mapValues.length ? `${formatValue(Math.min(...mapValues), indicator.id)}–${formatValue(Math.max(...mapValues), indicator.id)}` : "No data"}</strong><span>lowest to highest reported value</span></div>
          </div>
          <p className="analysis-filter-hint">Use the filters above to change the measure, year or geography. The place filter is only for the year-by-year chart.</p>
        </section>}

        <section className="story-section analysis-section" id="analysis-distribution">
          <div className="section-intro">
            <p className="plate-label">1 · How values vary</p>
            <h2>Are values clustered or spread out?</h2>
          </div>
          {indicator && <>
            <figure className="analysis-figure">
              <h3>Each bar shows how many places fall within a value range.</h3>
              <div className="analysis-chart-scroll"><DistributionChart values={mapValues} label={indicator.label}
                mean={summary.mean} median={summary.median} sd={summary.sd} /></div>
              <ul className="chart-legend" aria-label="Chart key">
                <li><i className="legend-bars" /> Places in this value range</li>
                <li><i className="legend-average" /> Average</li>
                <li><i className="legend-middle" /> Middle value</li>
                {summary.sd !== null && summary.sd > 0 && <li><i className="legend-normal" /> Normal-curve reference</li>}
              </ul>
              <figcaption className="analysis-reading">
                {summary.n
                  ? `The average is ${formatValue(summary.mean, indicator.id)} and the middle value is ${formatValue(summary.median, indicator.id)} ${indicator.unit}. If these differ, values may be unevenly spread.`
                  : "No published values are available for this measure and period."}
              </figcaption>
              <p className="read-with-care">The curve is a simple reference based on the average and spread; it does not mean the data follow a normal distribution or predict future outages.</p>
            </figure>
          </>}
        </section>

        <section className="story-section analysis-section" id="analysis-relationship">
          <div className="section-intro">
            <p className="plate-label">2 · Compare measures</p>
            <h2>Do places with more of one thing also tend to have more of another?</h2>
            <p>Each dot is one {level === "country" ? "country" : "region"}. Choose what goes on each axis.</p>
          </div>
          {indicator && comparisonIndicator && <figure className="analysis-figure">
            <div className="comparison-control">
              <label htmlFor="analysis-comparison">Compare {indicator.label} with</label>
              <select id="analysis-comparison" value={comparisonIndicator.id}
                onChange={(event) => setComparisonIndicatorId(event.target.value as IndicatorId)}>
                {comparisonIndicators.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </div>
            <h3>{indicator.label} and {comparisonIndicator.label}</h3>
            <p className="scatter-period">Showing {period === "average"
              ? "the 2022–2024 average"
              : period === "latest"
                ? comparisonLatestYear ? `the latest year with matching data (${comparisonLatestYear})` : "the latest year with matching data"
                : period} · {comparisonRows.length} places with both values</p>
            <div className="analysis-chart-scroll">
              <ScatterChart rows={comparisonRows}
                xLabel={chartMeasureName(indicator)}
                yLabel={chartMeasureName(comparisonIndicator)} />
            </div>
            <p className="scatter-axis-key">Horizontal: {indicator.label} ({indicator.unit}) · Vertical: {comparisonIndicator.label} ({comparisonIndicator.unit})</p>
            <figcaption className="analysis-reading">
              {comparisonRows.length < 2 || comparisonStrength === null
                ? "There are not enough matching places to compare these measures."
                : Math.abs(comparisonStrength) < 0.15
                  ? "There is no clear upward or downward pattern between these measures in the places shown."
                  : comparisonStrength > 0
                    ? "Places with higher values on the horizontal axis often also have higher values on the vertical axis."
                    : "Places with higher values on the horizontal axis often have lower values on the vertical axis."}
            </figcaption>
            <p className="read-with-care">This is a pattern among the places shown, not evidence that one measure causes the other. Only places with both values are included.</p>
          </figure>}
        </section>

        <section className="story-section analysis-section" id="analysis-ranking">
          <div className="section-intro">
            <p className="plate-label">3 · Places</p>
            <h2>Which places have the highest reported values?</h2>
          </div>
          {indicator && <>
            <figure className="analysis-figure">
              <h3>Ten highest · {period === "average" ? "2022–2024 average" : period === "latest" ? latestYear : period} ({indicator.unit})</h3>
              <div className="analysis-chart-scroll">
                <RankedBarChart rows={rankedValues} label={indicator.label} />
              </div>
              <figcaption className="analysis-reading">
                {rankedValues.length
                  ? `${rankedValues[0].name} has the highest reported value at ${formatValue(rankedValues[0].value, indicator.id)} ${indicator.unit}; the chart shows the ten largest published values.`
                  : "No published values are available to compare in this period."}
              </figcaption>
              <p className="read-with-care">A higher value does not always mean a better result; for example, more outage minutes means longer interruptions.</p>
            </figure>
          </>}
        </section>

        <section className="story-section analysis-section" id="analysis-trend">
          <div className="section-intro">
            <p className="plate-label">4 · Over time</p>
            <h2>How has the value changed for one place?</h2>
          </div>
          <figure className="analysis-figure">
            <h3>{currentEntity ? `${indicator?.label ?? "Measure"} in ${currentEntity.name}, by reported year` : "Choose a place to see its reported values over time"}</h3>
            {indicator && <AnnualTrendChart rows={trendRows} label={indicator.label} unit={indicator.unit} />}
            <figcaption className="analysis-reading">
              {trendRows.length > 1 && currentEntity && indicator
                ? `For ${currentEntity.name}, the reported value changed from ${formatValue(trendRows[0].value, indicator.id)} ${indicator.unit} in ${trendRows[0].year} to ${formatValue(trendRows[trendRows.length - 1].value, indicator.id)} ${indicator.unit} in ${trendRows[trendRows.length - 1].year}.`
                : trendRows.length === 1 && currentEntity && indicator
                  ? `${currentEntity.name} has one published value: ${formatValue(trendRows[0].value, indicator.id)} ${indicator.unit} in ${trendRows[0].year}.`
                  : "Choose a place with published values for the selected measure."}
            </figcaption>
            <p className="read-with-care">Read with care: gaps remain visible, and annual observations may reflect different conditions from year to year.</p>
          </figure>
        </section>

        <section className="story-section analysis-section" id="analysis-events">
          <div className="section-intro">
            <p className="plate-label">5 · Extra context</p>
            <h2>How much outage time is reported during exceptional events?</h2>
          </div>
          <figure className="analysis-figure">
            <h3>{exceptionalGapSeries.year
              ? `Largest differences in unplanned SAIDI, ${exceptionalGapSeries.year} (minutes per customer)`
              : "No matched SAIDI values are available"}</h3>
            <div className="analysis-chart-scroll">
              <RankedBarChart rows={exceptionalGapSeries.rows} label="Exceptional-event SAIDI difference" />
            </div>
            <figcaption className="analysis-reading">
              {exceptionalGapSeries.rows.length && exceptionalGapSeries.year
                ? `${exceptionalGapSeries.rows[0].name} has the largest reported difference at ${oneDecimal.format(exceptionalGapSeries.rows[0].value)} minutes per customer in ${exceptionalGapSeries.year}.`
                : "No matched country pairs are available for this comparison."}
            </figcaption>
            <p className="read-with-care">This compares two reported figures; it is not a direct measure of storms or other event exposure.</p>
          </figure>
        </section>

        <section className="story-section analysis-section" id="analysis-coverage">
          <div className="section-intro">
            <p className="plate-label">6 · Data gaps</p>
            <h2>How much of the expected information is available?</h2>
          </div>
          <figure className="analysis-figure">
            <h3>{coverageTotals.expected
              ? `${coverageTotals.values.toLocaleString("en")} of ${coverageTotals.expected.toLocaleString("en")} expected observations are published`
              : "Coverage counts are unavailable"}</h3>
            <CoverageChart rows={coverageChartRows} />
            <figcaption className="analysis-reading">
              {coverageTotals.expected
                ? `Across ${coverageChartRows.length} map measures, ${coverageTotals.values.toLocaleString("en")} of ${coverageTotals.expected.toLocaleString("en")} expected observations are published.`
                : "No coverage counts are available."}
            </figcaption>
            <p className="read-with-care">Countries and regions are counted separately. “Expected” follows each data source’s reporting rules.</p>
          </figure>
        </section>

        <section className="story-section legacy-analysis profile-section" id="profile">
          <div className="section-intro">
            <p className="plate-label">Country and region records</p>
            <h2>{currentEntity?.name ?? "Select a country or region"}</h2>
            <p>Each value carries its source year. Country and NUTS 2 observations are kept separate.</p>
          </div>
          <figure className="editorial-photo solar-photo">
            <img src={publicAsset("images/solar-farm.webp")}
              srcSet={`${publicAsset("images/solar-farm-480.webp")} 480w, ${publicAsset("images/solar-farm.webp")} 840w`}
              sizes="(max-width: 680px) calc(100vw - 36px), 880px"
              alt="Rows of solar panels stretch across a large field in the evening light."
              width="840" height="430" loading="lazy" />
          </figure>
          {data && indicator && <div className="profile-layout">
            <div className="profile-picker">
              <label htmlFor="entity-select">{level === "country" ? "Country" : "NUTS 2 region"}</label>
              <select id="entity-select" value={selectedEntityId ?? ""}
                onChange={(event) => setSelectedEntityId(event.target.value || null)}>
                <option value="">Choose {level === "country" ? "a country" : "a region"}</option>
                {profileEntities.map((entity) =>
                  <option key={entity.entity_id} value={entity.entity_id}>{entity.name}</option>)}
              </select>
              <p>Map selection and the drop-down use the same geographic level as the selected indicator.</p>
            </div>
            <div className="profile-record">
              {!currentEntity
                ? <p className="empty-profile">Choose a place to read its published figures.</p>
                : profileIndicators.length === 0
                  ? <p className="not-published">No figure is published for this place in the available source years.</p>
                  : domainOrder.map((domain) => {
                    const group = profileIndicators.filter((item) =>
                      item.domain === domain && item.id !== "caidi" && item.id !== exceptionalGapId);
                    if (!group.length) return null;
                    return <section className="record-group" key={domain}>
                      <h3>{domain}</h3>
                      <dl>
                        {group.map((item) => {
                          const rows = entityObservations.filter((row) => row.indicator_id === item.id);
                          const row = rows.sort((a, b) => b.year - a.year)[0];
                          if (!row || row.value === null) return null;
                          return <div className="record-row" key={item.id}>
                            <dt>{item.label}</dt>
                            <dd><span className="data-number">{formatValue(row.value, item.id)} {row.unit}</span>
                              <span className="record-year">{row.year}</span></dd>
                          </div>;
                        })}
                      </dl>
                    </section>;
                  })}
              {currentEntity?.level === "country" && derivedRows.length > 0 && (
                <section className="record-group">
                  <h3>Derived reliability figures</h3>
                  <dl>
                    {[caidiId, exceptionalGapId].map((id) => {
                      const row = derivedRows.filter((item) => item.id === id).sort((a, b) => b.year - a.year)[0];
                      const definition = data.indicators.find((item) => item.id === id);
                      if (!row || !definition) return null;
                      return <div className="record-row" key={id}>
                        <dt>{definition.label}</dt>
                        <dd><span className="data-number">{formatValue(row.value, id)} {definition.unit}</span>
                          <span className="record-year">{row.year}</span></dd>
                      </div>;
                    })}
                  </dl>
                  <p className="chart-caption">CAIDI is SAIDI ÷ SAIFI. The exceptional-event difference is the including series minus the excluding series; it is not a direct measure of storm exposure.</p>
                </section>
              )}
              {currentEntity?.level === "country" && !entityObservations.some((row) => isHeadlineReliability(row.indicator_id)) &&
                <p className="not-published">No default-series SAIDI or SAIFI figure is published for this country.</p>}
            </div>
          </div>}
        </section>

        <section className="story-section legacy-analysis gap-section" id="statistics">
          <div className="section-intro">
            <p className="plate-label">Plate 2 · Distribution</p>
            <h2>{indicator ? `${indicator.label} across ${level === "country" ? "countries" : "regions"}` : "The distribution of published values"}</h2>
            {indicator && <p>{period === "average" ? "Unweighted country averages of available 2022–2024 observations." : `Observations from ${period === "latest" ? latestYear : period}.`}</p>}
          </div>
          <div className="stat-block">
            {indicator && <>
              <p className="stat-kicker">{indicator.unit} · n = {summary.n}</p>
              <h3>How the values are spread</h3>
              <DistributionChart values={mapValues} label={indicator.label}
                mean={summary.mean} median={summary.median} sd={summary.sd} />
              <p className="chart-caption">Each bar counts countries or regions within a value range; the vertical axis is the number of places. Only published values from the selected period are included.</p>
              <div className="descriptive-line">
                <span>Average <b>{formatValue(summary.mean, indicator.id)}</b></span>
                <span>Middle value <b>{formatValue(summary.median, indicator.id)}</b></span>
                <span>Typical spread <b>{formatValue(summary.sd, indicator.id)}</b></span>
                <span>Lowest to highest <b>{mapValues.length ? `${formatValue(Math.min(...mapValues), indicator.id)}–${formatValue(Math.max(...mapValues), indicator.id)}` : "—"}</b></span>
              </div>
              <p className="chart-caption">The middle value splits the observations in half. “Typical spread” is the standard deviation; a larger number means values vary more around the average.</p>
            </>}
          </div>
          <div className="inequality-block exceptional-gap-block">
            <h3>Exceptional events add duration to the reported series.</h3>
            <p>{exceptionalGapSeries.year
              ? `Difference between unplanned SAIDI including and excluding exceptional events, ${exceptionalGapSeries.year}. Top 12 countries with a matched pair; n = ${exceptionalGapSeries.rows.length}.`
              : "No matched country pairs are available."}</p>
            <ExceptionalGapChart rows={exceptionalGapSeries.rows} />
            <p className="chart-caption">Source: CEER Benchmarking Report 7.1. A reporting difference, not a direct measure of storm exposure.</p>
          </div>
        </section>

        <section className="story-section legacy-analysis coverage-section" id="coverage">
          <div className="section-intro">
            <p className="plate-label">Plate 3 · Coverage</p>
            <h2>Where published figures are missing.</h2>
            <p>These counts compare reported values with the places and years expected in each source. A different definition means a value was reported on a basis that cannot be compared directly with the headline series.</p>
          </div>
          {data && <>
            <div className="coverage-summary-wrap">
              <table className="statistics-table coverage-summary">
                <thead><tr><th>Measure</th><th>Place</th><th>Reported</th><th>Missing</th><th>Different basis</th><th>Expected</th><th>Latest year</th></tr></thead>
                <tbody>{coverageRows.map(([id, summary]) => {
                  const definition = data.indicators.find((item) => item.id === id);
                  return <tr key={id}>
                    <th scope="row">{definition?.label ?? id}</th>
                    <td>{summary.level}</td><td>{summary.nValue}</td><td>{summary.nMissing}</td>
                    <td>{summary.nDifferentDefinition}</td>
                    <td>{summary.nExpected}</td><td>{summary.latestYear ?? "—"}</td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
            <details className="coverage-details">
              <summary>Show CEER coverage by country and year</summary>
              <div className="coverage-matrix-wrap">
              <table className="coverage-matrix">
                <thead><tr><th scope="col">Country</th>{Object.keys(data.coverage.indicators).map((id) =>
                  <th scope="col" key={id}>{data.indicators.find((item) => item.id === id)?.label ?? id}</th>)}</tr></thead>
                <tbody>{data.coverage.countries.map((country) => (
                  <tr key={country.geo}>
                    <th scope="row">{country.country}</th>
                    {Object.entries(data.coverage.indicators).map(([id]) => {
                      const cell = country.indicators[id];
                      return <td key={id} aria-label={`${country.country}: ${cell.nValue} values, ${cell.nMissing} missing, ${cell.nDifferentDefinition} different definition`}>
                        <span>Value {cell.nValue}</span><span>Missing {cell.nMissing}</span><span>Different definition {cell.nDifferentDefinition}</span>
                        <details><summary>Years</summary><span>{Object.entries(cell.byYear).map(([year, status]) => `${year}: ${status}`).join("; ")}</span></details>
                      </td>;
                    })}
                  </tr>
                ))}</tbody>
              </table>
              </div>
            </details>
            <p className="chart-caption">Each CEER cell covers six years, 2019–2024. Different-definition values remain in the downloadable source table but are not used in the default SAIDI and SAIFI series.</p>
          </>}
        </section>

        <section className="story-section method-section" id="method">
          <div className="section-intro">
            <p className="plate-label">Method and limits</p>
            <h2>Keep the definitions in view.</h2>
          </div>
          <div className="method-copy">
            <p><strong>SAIDI</strong> is the average duration of interruptions per customer; <strong>SAIFI</strong> is their average frequency. Headline indicators are unplanned outages excluding exceptional events. Other CEER variants remain in the full tidy download.</p>
            <p>NUTS 2 country comparisons are arithmetic means weighted by same-year regional population. A mean uses only regions with both a published indicator value and population; the pipeline records population coverage and does not fill absent values.</p>
            <p>HDI appears as a country overview only. It is not included in correlations or models because life expectancy and income are components of the index. This release does not combine country-level reliability with regional data in a model.</p>
            <p>Population density, underground cabling and weather exposure have not been added as explanatory variables because a comparable source series was not verified.</p>
            <p>This release does not calculate correlations with false-discovery-rate correction, regression confidence intervals, fitted distributions, Q–Q diagnostics, Lorenz curves, or Moran’s I. No results for those methods are presented.</p>
            {data?.metadata.limitations.map((limitation) => <p key={limitation}>{limitation}</p>)}
          </div>
          <div className="method-details">
            <details>
              <summary>Show the full descriptive summary for {indicator?.label ?? "the selected measure"}</summary>
              <dl className="method-summary">
                <div><dt>n</dt><dd>{summary.n}</dd></div>
                <div><dt>Average</dt><dd>{formatValue(summary.mean, indicator?.id ?? indicatorId)} {indicator?.unit ?? ""}</dd></div>
                <div><dt>Middle value</dt><dd>{formatValue(summary.median, indicator?.id ?? indicatorId)} {indicator?.unit ?? ""}</dd></div>
                <div><dt>Standard deviation</dt><dd>{formatValue(summary.sd, indicator?.id ?? indicatorId)} {indicator?.unit ?? ""}</dd></div>
                <div><dt>Lowest to highest</dt><dd>{mapValues.length && indicator
                  ? `${formatValue(Math.min(...mapValues), indicator.id)}–${formatValue(Math.max(...mapValues), indicator.id)} ${indicator.unit}`
                  : "Not published"}</dd></div>
              </dl>
            </details>
            <details>
              <summary>{currentEntity ? `Show all published values for ${currentEntity.name}` : "Show all published values for a selected place"}</summary>
              {!currentEntity
                ? <p className="not-published">Choose a country or region in the sticky controls above.</p>
                : profileIndicators.length === 0
                  ? <p className="not-published">No figure is published for this place in the available source years.</p>
                  : domainOrder.map((domain) => {
                    const group = profileIndicators.filter((item) =>
                      item.domain === domain && item.id !== caidiId && item.id !== exceptionalGapId);
                    if (!group.length) return null;
                    return <section className="record-group" key={domain}>
                      <h3>{domain}</h3>
                      <dl>
                        {group.map((item) => {
                          const row = entityObservations
                            .filter((observation) => observation.indicator_id === item.id)
                            .sort((a, b) => b.year - a.year)[0];
                          if (!row || row.value === null) return null;
                          return <div className="record-row" key={item.id}>
                            <dt>{item.label}</dt>
                            <dd><span className="data-number">{formatValue(row.value, item.id)} {row.unit}</span>
                              <span className="record-year">{row.year}</span></dd>
                          </div>;
                        })}
                      </dl>
                    </section>;
                  })}
              {currentEntity?.level === "country" && derivedRows.length > 0 && (
                <section className="record-group">
                  <h3>Derived reliability figures</h3>
                  <dl>
                    {[caidiId, exceptionalGapId].map((id) => {
                      const row = derivedRows.filter((item) => item.id === id).sort((a, b) => b.year - a.year)[0];
                      const definition = data?.indicators.find((item) => item.id === id);
                      if (!row || !definition) return null;
                      return <div className="record-row" key={id}>
                        <dt>{definition.label}</dt>
                        <dd><span className="data-number">{formatValue(row.value, id)} {definition.unit}</span>
                          <span className="record-year">{row.year}</span></dd>
                      </div>;
                    })}
                  </dl>
                </section>
              )}
            </details>
            {data && <details>
              <summary>Show coverage counts and the CEER country-by-year matrix</summary>
              <div className="coverage-summary-wrap">
                <table className="statistics-table coverage-summary">
                  <thead><tr><th>Measure</th><th>Place</th><th>Reported</th><th>Missing</th><th>Different basis</th><th>Expected</th><th>Latest year</th></tr></thead>
                  <tbody>{coverageRows.map(([id, coverage]) => {
                    const definition = data.indicators.find((item) => item.id === id);
                    return <tr key={id}>
                      <th scope="row">{definition?.label ?? id}</th>
                      <td>{coverage.level}</td><td>{coverage.nValue}</td><td>{coverage.nMissing}</td>
                      <td>{coverage.nDifferentDefinition}</td><td>{coverage.nExpected}</td>
                      <td>{coverage.latestYear ?? "—"}</td>
                    </tr>;
                  })}</tbody>
                </table>
              </div>
              <div className="coverage-matrix-wrap">
                <table className="coverage-matrix">
                  <thead><tr><th scope="col">Country</th>{Object.keys(data.coverage.indicators).map((id) =>
                    <th scope="col" key={id}>{data.indicators.find((item) => item.id === id)?.label ?? id}</th>)}</tr></thead>
                  <tbody>{data.coverage.countries.map((country) => (
                    <tr key={country.geo}>
                      <th scope="row">{country.country}</th>
                      {Object.entries(data.coverage.indicators).map(([id]) => {
                        const cell = country.indicators[id];
                        return <td key={id} aria-label={`${country.country}: ${cell.nValue} values, ${cell.nMissing} missing, ${cell.nDifferentDefinition} different definition`}>
                          <span>Reported {cell.nValue}</span><span>Missing {cell.nMissing}</span><span>Different basis {cell.nDifferentDefinition}</span>
                          <details><summary>Years</summary><span>{Object.entries(cell.byYear).map(([year, status]) => `${year}: ${status}`).join("; ")}</span></details>
                        </td>;
                      })}
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </details>}
          </div>
        </section>

        <section className="story-section sources-section" id="bibliography">
          <div className="section-intro">
            <p className="plate-label">Bibliography</p>
            <h2>Sources behind the atlas.</h2>
            <p>Dataset pages and methods used for the displayed measures and boundaries.</p>
          </div>
          <ol className="source-list">
            {sources.map((source) => <li key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.name}</a></li>)}
            <li><a href="https://ceer.eu/wp-content/uploads/2024/04/C19-EQS-95-03b_CEER-note-on-comparability-of-continuity-indicators.pdf" target="_blank" rel="noreferrer">CEER note on comparability of continuity indicators</a>.</li>
            <li><a href="https://ec.europa.eu/eurostat/statistics-explained/index.php?title=Electricity_and_heat_statistics" target="_blank" rel="noreferrer">Eurostat, Electricity and heat statistics</a>.</li>
            <li><a href="https://ec.europa.eu/eurostat/statistics-explained/index.php?title=Renewable_energy_statistics" target="_blank" rel="noreferrer">Eurostat, Renewable energy statistics</a>.</li>
            <li><a href="https://hdr.undp.org/data-center/documentation-and-downloads" target="_blank" rel="noreferrer">United Nations Development Programme, Human Development Reports data and downloads</a>.</li>
          </ol>
          {data && <p className="data-stamp">Data retrieved {new Date(data.metadata.retrievedAt).toLocaleDateString("en", { year: "numeric", month: "long", day: "numeric" })}.</p>}
        </section>
      </div>

      <footer className="publication-footer">
        <span>Europe’s Reliability Gap Atlas</span>
        <span>Country and regional observations · source years vary</span>
        <a className="download-link" href={publicAsset("data/observations.csv")} download="europe-reliability-gap-atlas-observations.csv">
          Download observations <span aria-hidden="true">↓</span>
        </a>
      </footer>
    </main>
  );
}

export default App;
