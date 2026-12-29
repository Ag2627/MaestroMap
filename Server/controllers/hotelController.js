import { ConfigurationError } from "../config/env.js";
import { getHotelsByCity, getHotelOffers } from "../agents/hotelService.js";

export async function getTopHotelPriceRange(req, res) {
  try {
    const { cityCode, checkInDate, checkOutDate, adults = 1, currency = "USD" } = req.body;

    if (!cityCode || !checkInDate || !checkOutDate) {
      return res.status(400).json({ error: "cityCode, checkInDate, and checkOutDate are required" });
    }

    // Step 1: Get all hotel IDs in city
    const hotelIds = await getHotelsByCity(cityCode);
    if (!hotelIds.length) return res.json({ totalHotels: 0, info: "No hotels found" });

    // Step 2: Batch hotelIds to avoid too long URLs
    const batchSize = 20;
    const batchPromises = [];

    for (let i = 0; i < hotelIds.length; i += batchSize) {
      const batch = hotelIds.slice(i, i + batchSize).join(",");
      batchPromises.push(getHotelOffers(batch, checkInDate, checkOutDate, adults, currency));
    }

    // Step 3: Fetch all batches in parallel
    const allResponses = await Promise.allSettled(batchPromises);
    let allOffers = [];
    allResponses.forEach(r => {
      if (r.status === "fulfilled" && r.value?.data) allOffers = allOffers.concat(r.value.data);
    });

    if (!allOffers.length) return res.json({ totalHotels: 0, info: "No offers found" });

    // Step 4: Map and sort by price
    const hotelsWithPrice = allOffers.map(h => {
      const hotelData = h.hotel;
      const offer = h.offers[0]; // take cheapest per hotel
      return {
        hotelId: hotelData.hotelId,
        name: hotelData.name,
        city: hotelData.cityCode,
        price: parseFloat(offer.price.total),
        currency: offer.price.currency,
        checkInDate: offer.checkInDate,
        checkOutDate: offer.checkOutDate,
        room: offer.room?.typeEstimated?.category || "N/A"
      };
    });

    hotelsWithPrice.sort((a, b) => a.price - b.price);

    // Step 5: Return top 10
    const top10 = hotelsWithPrice.slice(0, 10);
    const prices = top10.map(h => h.price);
    const minPrice = Math.min(...prices);
    const maxPrice = Math.max(...prices);

    return res.json({
      totalHotelsFound: allOffers.length,
      topHotels: top10,
      priceRange: { min: minPrice, max: maxPrice }
    });

  } catch (err) {
    if (err instanceof ConfigurationError) throw err;
    console.error("Hotel API error.");
    res.status(500).json({ error: "Failed to fetch hotel prices" });
  }
}
