import { fetchAndProcessPlaces } from "./GooglePlaces.js";
import { providerDeadline } from "../utils/providerHttp.js";

const types = ["tourist_attraction", "museum", "park"];

export async function planTrip(req, res) {
  const { destination1, destination2, travelType } = req.body;
  const lifetime = new AbortController();
  const cancel = () => { if (!res.writableFinished) lifetime.abort(); };
  res.once("close", cancel);
  const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(providerDeadline())]);
  try {
    const places = await Promise.allSettled([destination1, destination2].map((destination) =>
      fetchAndProcessPlaces({ destination, types, sort: "combined", limit: 7 }, { signal })));
    const column = (destination, index) => ({
      name: destination.name,
      attractions: places[index].status === "fulfilled" ? places[index].value.filter(({ name }) => typeof name === "string" && name.trim())
        .map(({ name, rating, reviews }) => ({
          name, rating, reviews, description: "Listed attraction. Check opening hours and admission separately.",
        })) : [],
    });
    const left = column(destination1, 0);
    const right = column(destination2, 1);
    if (!lifetime.signal.aborted) res.json({
      scope: "attractions_only",
      plan: {
        introduction: "Attraction comparison based on available listings.",
        destination1_analysis: left, destination2_analysis: right,
        comparison: { title: "Attractions for " + travelType + " travel", text: left.attractions.length && right.attractions.length
          ? "Listed attractions and ratings are available for both destinations."
          : "One or both destinations have insufficient attraction listings." },
        recommendation: {
          recommended_destination: "No recommendation",
          reasoning: "A dated comparison with a common origin is needed to compare weather, travel times, costs and events.",
        },
      },
    });
  } finally {
    res.off("close", cancel);
  }
}
