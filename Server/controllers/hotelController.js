import { getHotelsByCity, getHotelOffers } from "../agents/hotelService.js";
import { asProviderError } from "../utils/providerHttp.js";

export async function getTopHotelPriceRange(req, res) {
  const { cityCode, checkInDate, checkOutDate, adults = 1, currency = "USD" } = req.body;
  const hotelIds = await getHotelsByCity(cityCode);
  const shortlistedIds = hotelIds.slice(0, 100);
  const batches = [];
  for (let i = 0; i < shortlistedIds.length; i += 20) {
    batches.push(getHotelOffers(shortlistedIds.slice(i, i + 20).join(","), checkInDate, checkOutDate, adults, currency));
  }

  const results = await Promise.allSettled(batches);
  const failures = results.filter((result) => result.status === "rejected");
  if (batches.length && failures.length === batches.length) throw asProviderError(failures[0].reason);
  const offers = results.flatMap((result) => result.status === "fulfilled" ? result.value.data : []);
  const hotels = offers.flatMap(({ hotel, offers: choices }) => {
    const priced = (choices ?? []).filter((offer) => Number.isFinite(Number(offer.price?.total)) && Number(offer.price.total) > 0);
    if (!hotel || !priced.length) return [];
    const offer = priced.reduce((a, b) => Number(a.price.total) <= Number(b.price.total) ? a : b);
    return [{
      hotelId: hotel.hotelId, name: hotel.name, city: hotel.cityCode, price: Number(offer.price.total),
      currency: offer.price.currency, checkInDate: offer.checkInDate, checkOutDate: offer.checkOutDate,
      room: offer.room?.typeEstimated?.category || "N/A",
    }];
  }).sort((a, b) => a.price - b.price);
  const topHotels = hotels.slice(0, 10);
  const partial = failures.length > 0 || shortlistedIds.length < hotelIds.length;
  if (!topHotels.length) {
    return res.json({ totalHotels: 0, priceRange: null, partial, info: partial ? "No prices available from completed lookups." : "No offers found" });
  }
  res.json({
    totalHotelsFound: hotels.length, topHotels, partial,
    priceRange: { min: topHotels[0].price, max: topHotels.at(-1).price },
  });
}
