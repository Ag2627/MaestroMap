import { useEffect, useMemo, useState } from "react";
import { GoogleMap, Polyline } from "@react-google-maps/api";
import polyline from "@mapbox/polyline";

const container = { width: "100%", height: "100%" };
const lineStyle = { strokeColor: "#c2410c", strokeWeight: 5, strokeOpacity: 0.9 };

function decode(value) {
  if (!value || value.length > 32000) return [];
  try {
    const path = polyline.decode(value).map(([lat, lng]) => ({ lat, lng }));
    return path.length >= 2 && path.every(({ lat, lng }) => Number.isFinite(lat) && Math.abs(lat) <= 90
      && Number.isFinite(lng) && Math.abs(lng) <= 180) ? path : [];
  } catch {
    return [];
  }
}

export default function RoutePreview({ value }) {
  const path = useMemo(() => decode(value), [value]);
  const [map, setMap] = useState(null);
  useEffect(() => {
    if (!map || !path.length) return;
    const bounds = new window.google.maps.LatLngBounds();
    path.forEach((point) => bounds.extend(point));
    map.fitBounds(bounds, 36);
  }, [map, path]);
  if (!path.length) return <p className="text-sm text-gray-600">Map preview unavailable for this route.</p>;
  return <div className="h-60 overflow-hidden rounded-lg" aria-label="Map preview of the selected route">
    <GoogleMap mapContainerStyle={container} onLoad={setMap} options={{ streetViewControl: false, mapTypeControl: false }}>
      <Polyline path={path} options={lineStyle} />
    </GoogleMap>
  </div>;
}
