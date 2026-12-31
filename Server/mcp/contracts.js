import { datedDestinationSchema, itineraryToolInputSchema, routeLookupSchema } from "../domain/trip/request.js";
import { budgetToolInputSchema } from "../domain/trip/budgetContracts.js";
import { resultSchemas, validateAgentResult } from "../domain/trip/results.js";

export const tools = Object.freeze({
  get_weather: {
    agent: "weather", input: datedDestinationSchema,
    description: "Get available weather over up to 31 inclusive travel dates. Reports missing days and distinguishes daily forecasts from historical monthly estimates.",
  },
  get_routes: {
    agent: "maps", input: routeLookupSchema,
    description: "Look up independent route alternatives for one supported transport mode. Returns metres, seconds and available encoded geometry.",
  },
  generate_itinerary: {
    agent: "itinerary", input: itineraryToolInputSchema,
    description: "Create dated itinerary suggestions from supplied candidates and any trusted evidence available in this planning run. Scheduling is deterministic unless AI ranking is enabled by the host.",
  },
  optimise_budget: {
    agent: "budget", input: budgetToolInputSchema,
    description: "Compare bounded transport and lodging combinations using explicitly supplied cost estimates. All tool arguments are user evidence. Returns party totals, pricing gaps and comparable savings.",
  },
  get_events: {
    agent: "events", input: datedDestinationSchema,
    description: "Find available events overlapping up to 31 inclusive travel dates. Returns venues and source provenance and distinguishes empty results from service failure.",
  },
});

export function validateToolResult(agent, value) {
  if (value?.agent !== agent) throw new TypeError("Unexpected travel result agent.");
  return validateAgentResult(value);
}

// Joi represents a forbidden conditional property branch as {}. Keep the
// typed branch for discovery; the Joi validator still decides when it applies.
function describeOutput(node) {
  if (Array.isArray(node)) return node.map(describeOutput);
  if (!node || typeof node !== "object") return node;
  const typed = node.anyOf?.filter((option) => Object.keys(option).length !== 0);
  if (typed?.length === 1 && node.anyOf.length > 1) return describeOutput(typed[0]);
  const projected = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, describeOutput(value)]));
  // Joi puts null in the type union but omits it from the valid-value enum.
  if (Array.isArray(projected.type) && projected.type.includes("null") &&
      Array.isArray(projected.enum) && !projected.enum.includes(null)) {
    projected.enum = [...projected.enum, null];
  }
  return projected;
}

export function inputContract(schema) {
  const standard = schema["~standard"];
  return {
    "~standard": {
      ...standard,
      validate(input) {
        const { value, error } = schema.validate(input);
        return error ? { issues: [{ message: "Use the advertised travel fields, valid locations and a supported date range." }] } : { value };
      },
    },
  };
}

export function outputContract(agent) {
  const standard = resultSchemas[agent].prefs({ convert: false })["~standard"];
  const shape = () => {
    const projected = describeOutput(standard.jsonSchema.output());
    return { ...projected, required: [...new Set([...projected.required, "sources"])] };
  };
  return { "~standard": { ...standard, jsonSchema: { input: shape, output: shape } } };
}
