const maxMinor = BigInt(Number.MAX_SAFE_INTEGER);

const safeMinor = (amount) => amount <= maxMinor ? Number(amount) : null;

export function multiplyMinor(amountMinor, quantity) {
  return safeMinor(BigInt(amountMinor) * BigInt(quantity));
}

export function subtotalMinor(amounts) {
  const known = amounts.filter((amount) => amount !== null);
  return known.length ? safeMinor(known.reduce((sum, amount) => sum + BigInt(amount), 0n)) : null;
}

// Inputs have passed the budget and Maps schemas. Fuel is rounded once for
// the whole party, with exact integer arithmetic and half-up rounding.
export function estimateDrivingCost(distanceMeters, direction, {
  fuelMinorPerLitre, mileageMetresPerLitre, vehicles, additionalMinorPerVehicleJourney,
}) {
  const quantity = vehicles * (direction === "return" ? 2 : 1);
  const numerator = BigInt(distanceMeters) * BigInt(fuelMinorPerLitre) * BigInt(quantity);
  const divisor = BigInt(mileageMetresPerLitre);
  return {
    quantity,
    fuelMinor: safeMinor((numerator * 2n + divisor) / (2n * divisor)),
    additionalMinor: additionalMinorPerVehicleJourney === undefined ? null : multiplyMinor(additionalMinorPerVehicleJourney, quantity),
  };
}
