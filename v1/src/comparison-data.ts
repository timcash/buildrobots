import robotics from "./data/robotics-summary.json" with { type: "json" };
import electricity from "./data/electricity-summary.json" with { type: "json" };

export interface ComparisonRow { year: number; china: number; us: number }
export interface Comparison {
  title: string;
  unit: string;
  source: string;
  url: string;
  note: string;
  series: readonly ComparisonRow[];
}

// Adapted from deployrobotic's comparison-data.ts. Plot annual observations,
// rather than the source site's cumulative totals. Early unqualified China
// zero values are excluded, as in the source's robotics-data.ts.
export const comparisons: Record<string, Comparison> = {
  china: {
    title: "Industrial robots installed per year",
    unit: "robots",
    source: "IFR · World Robotics 2025",
    url: "https://ifr.org/ifr-press-releases/news/global-robot-demand-in-factories-doubles-over-10-years",
    note: "Annual installations by country of use; includes imported robots.",
    series: robotics.timeSeries.filter((row) => row.year >= 1999),
  },
  power: {
    title: "Electricity generated per year",
    unit: "TWh",
    source: "Ember · Yearly Electricity Data · CC BY 4.0",
    url: electricity.source.reference,
    note: "Annual electricity generation, measured in TWh. Snapshot: September 2026.",
    series: electricity.timeSeries,
  },
};

export const exactValue = (value: number) => value.toLocaleString("en-US", {
  maximumFractionDigits: 2,
});
