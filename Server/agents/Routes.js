import { getRoutes } from "./MapAgent.js";

export async function findBestRoutes(req, res) {
  const { origin, destination, travelMode } = req.body;
  res.json(await getRoutes(origin, destination, travelMode));
}
