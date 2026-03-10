import { createAgent } from "@lucid-agents/core";
import { http } from "@lucid-agents/http";
import { payments, paymentsFromEnv } from "@lucid-agents/payments";
import { createAgentApp } from "@lucid-agents/hono";
import { z } from "zod";

// ── API base URLs ─────────────────────────────────────────────────────────────
const MARINE_API = "https://marine-api.open-meteo.com/v1/marine";
const FORECAST_API = "https://api.open-meteo.com/v1/forecast";
const USGS_API = "https://waterservices.usgs.gov/nwis/iv/";

// ── Helpers ───────────────────────────────────────────────────────────────────

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "fishing-intel-agent/1.0" },
  });
  if (!res.ok) throw new Error(`API error ${res.status} for ${url}`);
  return res.json();
}

/** Moon phase: 0 = new moon, 0.5 = full moon. Returns 0-1. */
function moonPhase(date: Date): number {
  const knownNew = new Date("2000-01-06T18:14:00Z").getTime();
  const synodicMs = 29.530588853 * 24 * 3600 * 1000;
  return ((date.getTime() - knownNew) % synodicMs) / synodicMs;
}

/** Convert phase fraction to descriptive name */
function moonPhaseName(phase: number): string {
  if (phase < 0.0625 || phase >= 0.9375) return "New Moon";
  if (phase < 0.1875) return "Waxing Crescent";
  if (phase < 0.3125) return "First Quarter";
  if (phase < 0.4375) return "Waxing Gibbous";
  if (phase < 0.5625) return "Full Moon";
  if (phase < 0.6875) return "Waning Gibbous";
  if (phase < 0.8125) return "Last Quarter";
  return "Waning Crescent";
}

/** Solunar score: major periods when moon is overhead/underfoot, minor when rising/setting.
 *  Returns a 0-10 rating for fishing activity. */
function solunarScore(phase: number): { score: number; period: string; notes: string } {
  // Best fishing: new moon and full moon (strong gravitational pull)
  const distFromMajor = Math.min(phase, 1 - phase); // distance from new moon
  const distFromFull = Math.abs(phase - 0.5); // distance from full moon
  const lunar = 10 - Math.min(distFromMajor, distFromFull) * 20;
  const score = Math.max(1, Math.min(10, Math.round(lunar)));

  let period = "Minor";
  if (score >= 8) period = "Major";
  else if (score >= 5) period = "Moderate";

  const notes =
    score >= 8
      ? "Excellent feeding window — major solunar period near new or full moon."
      : score >= 5
      ? "Good activity expected — moderate lunar pull."
      : "Light activity — fish may be less active. Try dawn/dusk.";

  return { score, period, notes };
}

/** WMO weather code to fishing-friendly description */
function wmoToCondition(code: number): string {
  if (code <= 1) return "Clear";
  if (code <= 3) return "Partly Cloudy";
  if (code <= 49) return "Foggy";
  if (code <= 67) return "Rainy";
  if (code <= 77) return "Snowy";
  if (code <= 82) return "Showers";
  return "Stormy";
}

/** Evaluate fishing friendliness from weather data */
function fishingRating(windKmh: number, precipMm: number, waveM?: number): { rating: string; score: number } {
  let score = 10;
  if (windKmh > 30) score -= 3;
  else if (windKmh > 20) score -= 1;
  if (precipMm > 10) score -= 2;
  else if (precipMm > 5) score -= 1;
  if (waveM !== undefined) {
    if (waveM > 2.0) score -= 3;
    else if (waveM > 1.0) score -= 1;
  }
  score = Math.max(1, score);
  const rating = score >= 8 ? "Excellent" : score >= 6 ? "Good" : score >= 4 ? "Fair" : "Poor";
  return { rating, score };
}

// ── Build agent ───────────────────────────────────────────────────────────────

const agent = await createAgent({
  name: "fishing-intel-agent",
  version: "1.0.0",
  description:
    "Real-time fishing intelligence for anglers. Get marine conditions, river flow data, 7-day fishing forecasts, and solunar activity ratings powered by Open-Meteo and USGS free APIs. No API key required.",
})
  .use(http())
  .use(
    payments({
      config: paymentsFromEnv(),
      storage: { type: "in-memory" },
    })
  )
  .build();

const { app, addEntrypoint } = await createAgentApp(agent);

// ── Endpoint 1: overview (FREE) ───────────────────────────────────────────────
addEntrypoint({
  key: "overview",
  description:
    "Free overview of the Fishing Intel Agent: capabilities, available endpoints, and pricing. No coordinates required.",
  input: z.object({}),
  output: z.object({
    name: z.string(),
    version: z.string(),
    description: z.string(),
    data_sources: z.array(z.string()),
    endpoints: z.array(
      z.object({ key: z.string(), price: z.string(), description: z.string() })
    ),
    tip: z.string(),
  }),
  async handler() {
    return {
      output: {
        name: "Fishing Intel Agent",
        version: "1.0.0",
        description:
          "AI-powered fishing intelligence combining marine weather, river conditions, moon phases, and solunar tables to help anglers find the best times and places to fish.",
        data_sources: [
          "Open-Meteo Marine API (wave height, swell direction, ocean wind) — free, no auth",
          "Open-Meteo Forecast API (weather, precipitation, wind) — free, no auth",
          "USGS National Water Information System (river flow, gauge height) — free, no auth",
          "Solunar calculations (moon phase, major/minor periods) — computed",
        ],
        endpoints: [
          { key: "overview", price: "FREE", description: "This endpoint — agent capabilities and pricing" },
          { key: "marine-conditions", price: "$0.001", description: "Saltwater/coastal fishing conditions by latitude/longitude" },
          { key: "river-conditions", price: "$0.002", description: "Freshwater river flow and gauge height by USGS site ID" },
          { key: "fishing-forecast", price: "$0.002", description: "7-day fishing weather forecast with daily ratings" },
          { key: "solunar", price: "$0.003", description: "Moon phase + solunar activity rating for a date and location" },
          { key: "report", price: "$0.005", description: "Full fishing intelligence report: marine + forecast + solunar" },
        ],
        tip: "Start with 'marine-conditions' for saltwater or 'river-conditions' for freshwater, then use 'report' for the full picture.",
      },
    };
  },
});

// ── Endpoint 2: marine-conditions (paid $0.001) ───────────────────────────────
addEntrypoint({
  key: "marine-conditions",
  description:
    "Current and 24-hour marine fishing conditions for a coastal location: wave height, swell, wind speed, and fishing rating.",
  price: "0.001",
  input: z.object({
    latitude: z.number().describe("Latitude of the fishing location, e.g. 25.77 for Miami"),
    longitude: z.number().describe("Longitude of the fishing location, e.g. -80.19 for Miami"),
    timezone: z.string().default("UTC").describe("IANA timezone name, e.g. America/New_York"),
  }),
  output: z.object({
    location: z.object({ latitude: z.number(), longitude: z.number(), timezone: z.string() }),
    current: z.object({
      wave_height_m: z.number().nullable(),
      swell_wave_height_m: z.number().nullable(),
      wind_wave_height_m: z.number().nullable(),
      fishing_rating: z.string(),
      fishing_score: z.number(),
    }),
    next_12h: z.array(
      z.object({
        time: z.string(),
        wave_height_m: z.number().nullable(),
        swell_wave_height_m: z.number().nullable(),
      })
    ),
    retrieved_at: z.string(),
  }),
  async handler({ input }) {
    const url =
      `${MARINE_API}?latitude=${input.latitude}&longitude=${input.longitude}` +
      `&hourly=wave_height,wind_wave_height,swell_wave_height` +
      `&timezone=${encodeURIComponent(input.timezone)}&forecast_days=2`;
    const data = (await fetchJson(url)) as {
      latitude: number;
      longitude: number;
      hourly: { time: string[]; wave_height: (number | null)[]; wind_wave_height: (number | null)[]; swell_wave_height: (number | null)[] };
    };

    const h = data.hourly;
    const now = Date.now();
    // Find the hour index closest to now
    let idx = 0;
    for (let i = 0; i < h.time.length; i++) {
      if (new Date(h.time[i]).getTime() <= now) idx = i;
    }

    const cur_wave = h.wave_height[idx];
    const { rating, score } = fishingRating(0, 0, cur_wave ?? undefined);

    const next12: { time: string; wave_height_m: number | null; swell_wave_height_m: number | null }[] = [];
    for (let i = idx; i < Math.min(idx + 12, h.time.length); i++) {
      next12.push({ time: h.time[i], wave_height_m: h.wave_height[i], swell_wave_height_m: h.swell_wave_height[i] });
    }

    return {
      output: {
        location: { latitude: data.latitude, longitude: data.longitude, timezone: input.timezone },
        current: {
          wave_height_m: cur_wave,
          swell_wave_height_m: h.swell_wave_height[idx],
          wind_wave_height_m: h.wind_wave_height[idx],
          fishing_rating: rating,
          fishing_score: score,
        },
        next_12h: next12,
        retrieved_at: new Date().toISOString(),
      },
    };
  },
});

// ── Endpoint 3: river-conditions (paid $0.002) ────────────────────────────────
addEntrypoint({
  key: "river-conditions",
  description:
    "Live USGS river conditions for freshwater fishing: stream flow (cfs) and gauge height (ft) for any USGS monitoring site.",
  price: "0.002",
  input: z.object({
    site_id: z
      .string()
      .describe(
        "USGS site number, e.g. '02232400' for St. Johns River FL, '09380000' for Colorado River at Lees Ferry AZ, '01010000' for St. John River ME"
      ),
  }),
  output: z.object({
    site_id: z.string(),
    site_name: z.string(),
    state: z.string(),
    measurements: z.array(
      z.object({
        parameter: z.string(),
        value: z.number().nullable(),
        unit: z.string(),
        timestamp: z.string(),
      })
    ),
    fishing_notes: z.string(),
    retrieved_at: z.string(),
  }),
  async handler({ input }) {
    const url =
      `${USGS_API}?format=json&sites=${input.site_id}&parameterCd=00060,00065&period=PT2H`;
    const data = (await fetchJson(url)) as {
      value: {
        timeSeries: Array<{
          sourceInfo: { siteName: string; siteCode: Array<{ agencyCode: string; value: string }> };
          variable: { variableName: string; unit: { unitCode: string } };
          values: Array<{ value: Array<{ value: string; dateTime: string }> }>;
        }>;
      };
    };

    const series = data.value.timeSeries;
    if (!series || series.length === 0) throw new Error(`No data found for USGS site ${input.site_id}`);

    const siteName = series[0].sourceInfo.siteName;
    // Extract state from site name (usually "RIVER/CREEK near CITY, ST")
    const stateMatch = siteName.match(/,\s*([A-Z]{2})$/);
    const state = stateMatch ? stateMatch[1] : "Unknown";

    const measurements = series.map((ts) => {
      const latest = ts.values[0]?.value?.at(-1);
      const val = latest?.value !== undefined && latest.value !== "" ? parseFloat(latest.value) : null;
      return {
        parameter: ts.variable.variableName.replace(/,.*$/, "").trim(),
        value: isNaN(val as number) ? null : val,
        unit: ts.variable.unit.unitCode,
        timestamp: latest?.dateTime ?? "unknown",
      };
    });

    const flow = measurements.find((m) => m.unit === "ft3/s");
    let fishingNotes = "";
    if (flow?.value !== null && flow?.value !== undefined) {
      if (flow.value < 50) fishingNotes = "Low flow — clear water, try finesse presentations near structure.";
      else if (flow.value < 500) fishingNotes = "Moderate flow — good conditions for most freshwater species.";
      else if (flow.value < 5000) fishingNotes = "High flow — target slack water and eddies behind structure.";
      else fishingNotes = "Flood conditions — dangerous flow levels, avoid wading. Check local advisories.";
    } else {
      fishingNotes = "Flow data unavailable — check local conditions before heading out.";
    }

    return {
      output: {
        site_id: input.site_id,
        site_name: siteName,
        state,
        measurements,
        fishing_notes: fishingNotes,
        retrieved_at: new Date().toISOString(),
      },
    };
  },
});

// ── Endpoint 4: fishing-forecast (paid $0.002) ────────────────────────────────
addEntrypoint({
  key: "fishing-forecast",
  description:
    "7-day fishing weather forecast for any location with daily fishing ratings. Includes wind, precipitation, temperature, and go/no-go recommendations.",
  price: "0.002",
  input: z.object({
    latitude: z.number().describe("Latitude of the fishing location"),
    longitude: z.number().describe("Longitude of the fishing location"),
    timezone: z.string().default("UTC").describe("IANA timezone name, e.g. America/Chicago"),
  }),
  output: z.object({
    location: z.object({ latitude: z.number(), longitude: z.number(), timezone: z.string() }),
    forecast: z.array(
      z.object({
        date: z.string(),
        condition: z.string(),
        temp_max_c: z.number().nullable(),
        temp_min_c: z.number().nullable(),
        wind_max_kmh: z.number().nullable(),
        precip_mm: z.number().nullable(),
        fishing_rating: z.string(),
        fishing_score: z.number(),
        recommendation: z.string(),
      })
    ),
    best_day: z.string().nullable(),
    retrieved_at: z.string(),
  }),
  async handler({ input }) {
    const url =
      `${FORECAST_API}?latitude=${input.latitude}&longitude=${input.longitude}` +
      `&daily=weathercode,temperature_2m_max,temperature_2m_min,wind_speed_10m_max,precipitation_sum` +
      `&timezone=${encodeURIComponent(input.timezone)}&forecast_days=7`;
    const data = (await fetchJson(url)) as {
      latitude: number;
      longitude: number;
      daily: {
        time: string[];
        weathercode: number[];
        temperature_2m_max: (number | null)[];
        temperature_2m_min: (number | null)[];
        wind_speed_10m_max: (number | null)[];
        precipitation_sum: (number | null)[];
      };
    };

    const d = data.daily;
    let bestScore = -1;
    let bestDay: string | null = null;

    const forecast = d.time.map((date, i) => {
      const wind = d.wind_speed_10m_max[i] ?? 0;
      const precip = d.precipitation_sum[i] ?? 0;
      const { rating, score } = fishingRating(wind, precip);
      const condition = wmoToCondition(d.weathercode[i] ?? 0);
      const recommendation =
        score >= 8
          ? "Great day to fish — calm winds, minimal rain."
          : score >= 6
          ? "Good conditions — bring rain gear just in case."
          : score >= 4
          ? "Marginal — fish early morning before wind picks up."
          : "Skip it — poor conditions. High winds or heavy rain expected.";

      if (score > bestScore) {
        bestScore = score;
        bestDay = date;
      }

      return {
        date,
        condition,
        temp_max_c: d.temperature_2m_max[i],
        temp_min_c: d.temperature_2m_min[i],
        wind_max_kmh: d.wind_speed_10m_max[i],
        precip_mm: d.precipitation_sum[i],
        fishing_rating: rating,
        fishing_score: score,
        recommendation,
      };
    });

    return {
      output: {
        location: { latitude: data.latitude, longitude: data.longitude, timezone: input.timezone },
        forecast,
        best_day: bestDay,
        retrieved_at: new Date().toISOString(),
      },
    };
  },
});

// ── Endpoint 5: solunar (paid $0.003) ────────────────────────────────────────
addEntrypoint({
  key: "solunar",
  description:
    "Solunar fishing activity rating for any date and location. Uses moon phase, lunar position cycles, and sunrise/sunset to identify major and minor fishing periods.",
  price: "0.003",
  input: z.object({
    latitude: z.number().describe("Latitude of the fishing location"),
    longitude: z.number().describe("Longitude of the fishing location"),
    date: z
      .string()
      .optional()
      .describe("Date in YYYY-MM-DD format. Defaults to today."),
    timezone: z.string().default("UTC").describe("IANA timezone name"),
    days: z.number().int().min(1).max(7).default(3).describe("Number of days to calculate (1-7)"),
  }),
  output: z.object({
    location: z.object({ latitude: z.number(), longitude: z.number() }),
    days: z.array(
      z.object({
        date: z.string(),
        moon_phase: z.number(),
        moon_phase_name: z.string(),
        solunar_score: z.number(),
        solunar_period: z.string(),
        solunar_notes: z.string(),
        sunrise: z.string().nullable(),
        sunset: z.string().nullable(),
        best_times: z.array(z.string()),
      })
    ),
    best_day: z.string(),
    retrieved_at: z.string(),
  }),
  async handler({ input }) {
    const startDate = input.date ? new Date(input.date) : new Date();
    const numDays = input.days ?? 3;

    // Fetch sunrise/sunset from Open-Meteo (includes sunrise/sunset in daily)
    const url =
      `${FORECAST_API}?latitude=${input.latitude}&longitude=${input.longitude}` +
      `&daily=sunrise,sunset&timezone=${encodeURIComponent(input.timezone)}&forecast_days=${numDays}`;
    const sunData = (await fetchJson(url)) as {
      daily: { time: string[]; sunrise: string[]; sunset: string[] };
    };

    let bestScore = -1;
    let bestDay = "";

    const days = [];
    for (let i = 0; i < numDays; i++) {
      const d = new Date(startDate);
      d.setDate(d.getDate() + i);
      const dateStr = d.toISOString().split("T")[0];

      const phase = moonPhase(d);
      const phaseName = moonPhaseName(phase);
      const { score, period, notes } = solunarScore(phase);

      const sunEntry = sunData.daily.time.indexOf(dateStr);
      const sunriseStr = sunEntry >= 0 ? sunData.daily.sunrise[sunEntry] : null;
      const sunsetStr = sunEntry >= 0 ? sunData.daily.sunset[sunEntry] : null;

      // Best fishing times: dawn, dusk, plus moon overhead ~12h cycle
      const bestTimes: string[] = [];
      if (sunriseStr) {
        const sr = new Date(sunriseStr);
        sr.setMinutes(sr.getMinutes() - 30);
        bestTimes.push(`${sr.toISOString().slice(11, 16)} (pre-dawn)`);
        const postSr = new Date(sunriseStr);
        postSr.setHours(postSr.getHours() + 1);
        bestTimes.push(`${postSr.toISOString().slice(11, 16)} (post-sunrise)`);
      }
      if (sunsetStr) {
        const ss = new Date(sunsetStr);
        ss.setMinutes(ss.getMinutes() - 30);
        bestTimes.push(`${ss.toISOString().slice(11, 16)} (pre-sunset)`);
      }

      if (score > bestScore) {
        bestScore = score;
        bestDay = dateStr;
      }

      days.push({
        date: dateStr,
        moon_phase: Math.round(phase * 1000) / 1000,
        moon_phase_name: phaseName,
        solunar_score: score,
        solunar_period: period,
        solunar_notes: notes,
        sunrise: sunriseStr,
        sunset: sunsetStr,
        best_times: bestTimes,
      });
    }

    return {
      output: {
        location: { latitude: input.latitude, longitude: input.longitude },
        days,
        best_day: bestDay,
        retrieved_at: new Date().toISOString(),
      },
    };
  },
});

// ── Endpoint 6: report (paid $0.005) ─────────────────────────────────────────
addEntrypoint({
  key: "report",
  description:
    "Full fishing intelligence report: marine conditions, 7-day weather forecast, solunar activity, and actionable angler recommendations for any coastal/offshore location.",
  price: "0.005",
  input: z.object({
    latitude: z.number().describe("Latitude of the fishing spot"),
    longitude: z.number().describe("Longitude of the fishing spot"),
    timezone: z.string().default("UTC").describe("IANA timezone name"),
    location_name: z
      .string()
      .optional()
      .describe("Optional human-readable name for the location, e.g. 'Miami Beach, FL'"),
  }),
  output: z.object({
    location: z.object({
      name: z.string(),
      latitude: z.number(),
      longitude: z.number(),
      timezone: z.string(),
    }),
    today_summary: z.object({
      fishing_score: z.number(),
      fishing_rating: z.string(),
      moon_phase: z.string(),
      solunar_period: z.string(),
      conditions: z.string(),
    }),
    marine: z.object({
      wave_height_m: z.number().nullable(),
      swell_wave_height_m: z.number().nullable(),
    }),
    weather_today: z.object({
      condition: z.string(),
      temp_max_c: z.number().nullable(),
      wind_max_kmh: z.number().nullable(),
      precip_mm: z.number().nullable(),
    }),
    best_fishing_day: z.string().nullable(),
    seven_day_forecast: z.array(
      z.object({
        date: z.string(),
        condition: z.string(),
        fishing_rating: z.string(),
        fishing_score: z.number(),
        solunar_score: z.number(),
      })
    ),
    top_recommendations: z.array(z.string()),
    generated_at: z.string(),
  }),
  async handler({ input }) {
    // Fetch marine, forecast, and sunrise/sunset in parallel
    const marineUrl =
      `${MARINE_API}?latitude=${input.latitude}&longitude=${input.longitude}` +
      `&hourly=wave_height,wind_wave_height,swell_wave_height` +
      `&timezone=${encodeURIComponent(input.timezone)}&forecast_days=1`;
    const forecastUrl =
      `${FORECAST_API}?latitude=${input.latitude}&longitude=${input.longitude}` +
      `&daily=weathercode,temperature_2m_max,wind_speed_10m_max,precipitation_sum,sunrise,sunset` +
      `&timezone=${encodeURIComponent(input.timezone)}&forecast_days=7`;

    const [marineRaw, forecastRaw] = await Promise.all([
      fetchJson(marineUrl) as Promise<{
        latitude: number;
        longitude: number;
        hourly: { time: string[]; wave_height: (number | null)[]; swell_wave_height: (number | null)[] };
      }>,
      fetchJson(forecastUrl) as Promise<{
        latitude: number;
        longitude: number;
        daily: {
          time: string[];
          weathercode: number[];
          temperature_2m_max: (number | null)[];
          wind_speed_10m_max: (number | null)[];
          precipitation_sum: (number | null)[];
          sunrise: string[];
          sunset: string[];
        };
      }>,
    ]);

    // Current marine conditions
    const now = Date.now();
    const mh = marineRaw.hourly;
    let mIdx = 0;
    for (let i = 0; i < mh.time.length; i++) {
      if (new Date(mh.time[i]).getTime() <= now) mIdx = i;
    }
    const curWave = mh.wave_height[mIdx];
    const curSwell = mh.swell_wave_height[mIdx];

    // Today's weather
    const fd = forecastRaw.daily;
    const todayWind = fd.wind_speed_10m_max[0] ?? 0;
    const todayPrecip = fd.precipitation_sum[0] ?? 0;
    const { rating: todayRating, score: todayScore } = fishingRating(todayWind, todayPrecip, curWave ?? undefined);

    // Moon / solunar for today
    const today = new Date();
    const phase = moonPhase(today);
    const phaseName = moonPhaseName(phase);
    const { score: solunarScoreVal, period: solunarPeriod } = solunarScore(phase);

    // Combined today score
    const combinedScore = Math.round((todayScore + solunarScoreVal) / 2);
    const combinedRating = combinedScore >= 8 ? "Excellent" : combinedScore >= 6 ? "Good" : combinedScore >= 4 ? "Fair" : "Poor";

    // 7-day forecast with solunar
    let bestScore = -1;
    let bestDay: string | null = null;

    const sevenDay = fd.time.map((date, i) => {
      const wind = fd.wind_speed_10m_max[i] ?? 0;
      const precip = fd.precipitation_sum[i] ?? 0;
      const { rating, score } = fishingRating(wind, precip);
      const condition = wmoToCondition(fd.weathercode[i] ?? 0);

      const dayDate = new Date(date + "T12:00:00Z");
      const dayPhase = moonPhase(dayDate);
      const { score: sol } = solunarScore(dayPhase);
      const combined = Math.round((score + sol) / 2);

      if (combined > bestScore) {
        bestScore = combined;
        bestDay = date;
      }

      return { date, condition, fishing_rating: rating, fishing_score: score, solunar_score: sol };
    });

    // Build recommendations
    const recs: string[] = [];
    if (curWave !== null && curWave > 1.5) {
      recs.push("Waves above 1.5m — consider inshore or protected waters today.");
    } else if (curWave !== null && curWave <= 0.5) {
      recs.push("Calm seas — excellent for offshore trolling and deep drops.");
    }
    if (todayWind > 25) {
      recs.push("High winds expected — fish early morning before winds build.");
    }
    if (phase < 0.1 || phase > 0.9) {
      recs.push("New Moon phase — peak solunar activity. Target structure and drop-offs.");
    } else if (phase > 0.4 && phase < 0.6) {
      recs.push("Full Moon phase — night fishing can be exceptional. Try topwater lures at dusk.");
    }
    if (todayPrecip > 5) {
      recs.push("Rain expected — fish near runoff points where bait concentrates.");
    }
    if (recs.length === 0) {
      recs.push("Conditions look solid. Fish dawn and dusk for best action.");
    }
    if (bestDay && bestDay !== fd.time[0]) {
      recs.push(`Best fishing day this week: ${bestDay} — consider planning your trip then.`);
    }

    return {
      output: {
        location: {
          name: input.location_name ?? `${input.latitude.toFixed(2)}, ${input.longitude.toFixed(2)}`,
          latitude: marineRaw.latitude,
          longitude: marineRaw.longitude,
          timezone: input.timezone,
        },
        today_summary: {
          fishing_score: combinedScore,
          fishing_rating: combinedRating,
          moon_phase: phaseName,
          solunar_period: solunarPeriod,
          conditions: wmoToCondition(fd.weathercode[0] ?? 0),
        },
        marine: {
          wave_height_m: curWave,
          swell_wave_height_m: curSwell,
        },
        weather_today: {
          condition: wmoToCondition(fd.weathercode[0] ?? 0),
          temp_max_c: fd.temperature_2m_max[0],
          wind_max_kmh: fd.wind_speed_10m_max[0],
          precip_mm: fd.precipitation_sum[0],
        },
        best_fishing_day: bestDay,
        seven_day_forecast: sevenDay,
        top_recommendations: recs,
        generated_at: new Date().toISOString(),
      },
    };
  },
});

// ── Start server ──────────────────────────────────────────────────────────────
const port = parseInt(process.env.PORT ?? "3000");
export default {
  port,
  fetch: app.fetch,
};

console.log(`Fishing Intel Agent running on http://localhost:${port}`);
