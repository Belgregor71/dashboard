const nullableNumber = { anyOf: [{ type: "number" }, { type: "null" }] };
const nullableString = { anyOf: [{ type: "string" }, { type: "null" }] };
const condition = {
  type: "object",
  required: ["code", "label", "icon", "intensity", "thunder"],
  properties: {
    code: nullableNumber,
    label: nullableString,
    icon: nullableString,
    intensity: { anyOf: [{ enum: ["light", "moderate", "heavy"] }, { type: "null" }] },
    thunder: { type: "boolean" }
  },
  additionalProperties: false
};

export const weatherNowSchema = {
  type: "object",
  required: ["location", "now", "day"],
  properties: {
    location: {
      type: "object",
      required: ["name", "tz"],
      properties: {
        name: { type: "string" },
        tz: { type: "string" }
      },
      additionalProperties: false
    },
    now: {
      type: "object",
      required: ["temp_c", "feels_like_c", "condition", "wind_kph", "wind_bearing", "wind_gust_kph", "cloud_pct", "humidity_pct", "uv", "rain_chance_pct"],
      properties: {
        temp_c: nullableNumber,
        feels_like_c: nullableNumber,
        condition: {
          type: "object",
          required: ["code", "label", "icon", "intensity", "thunder"],
          properties: {
            code: nullableNumber,
            label: nullableString,
            icon: nullableString,
            intensity: { anyOf: [{ enum: ["light", "moderate", "heavy"] }, { type: "null" }] },
            thunder: { type: "boolean" }
          },
          additionalProperties: false
        },
        wind_kph: nullableNumber,
        // additionalProperties is false on this object, so these must be
        // DECLARED here or a response carrying them fails validation outright.
        wind_bearing: nullableNumber,
        wind_gust_kph: nullableNumber,
        cloud_pct: nullableNumber,
        humidity_pct: nullableNumber,
        uv: nullableNumber,
        rain_chance_pct: nullableNumber
      },
      additionalProperties: false
    },
    day: {
      type: "object",
      required: ["high_c", "low_c", "rest", "sunrise", "sunset"],
      properties: {
        high_c: nullableNumber,
        low_c: nullableNumber,
        rest: {
          type: "object",
          required: ["condition", "rain_chance_pct"],
          properties: { condition, rain_chance_pct: nullableNumber },
          additionalProperties: false
        },
        sunrise: nullableString,
        sunset: nullableString
      },
      additionalProperties: false
    }
  },
  additionalProperties: false
};

export const weatherForecastSchema = {
  type: "object",
  required: ["days"],
  properties: {
    days: {
      type: "array",
      items: {
        type: "object",
        required: ["date", "high_c", "low_c", "condition", "rain_chance_pct"],
        properties: {
          date: { type: "string" },
          high_c: nullableNumber,
          low_c: nullableNumber,
          condition: {
            type: "object",
            required: ["code", "label", "icon", "intensity", "thunder"],
            properties: {
              code: nullableNumber,
              label: nullableString,
              icon: nullableString,
              intensity: { anyOf: [{ enum: ["light", "moderate", "heavy"] }, { type: "null" }] },
              thunder: { type: "boolean" }
            },
            additionalProperties: false
          },
          rain_chance_pct: nullableNumber
        },
        additionalProperties: false
      }
    }
  },
  additionalProperties: false
};
