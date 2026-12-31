import toast from "react-hot-toast";
import { apiFetch } from "../lib/api";
import { useState, useRef } from "react";
import { GoogleMap, Marker, Autocomplete, InfoWindow } from "@react-google-maps/api";

import OptionalMaps from "./OptionalMaps";

const containerStyle = { width: "100%", height: "100%" };
const defaultCenter = { lat: 20.5937, lng: 78.9629 };

// Hidden kinds list
const HIDDEN_KINDS = [
  "museums",
  "interesting_places",
  "religion",
  "other_temples",
  "cultural",
];

function OpenTripPlacesContent({ isLoaded }) {
  const [destLatLng, setDestLatLng] = useState(null);
  const [places, setPlaces] = useState([]);
  const [coordinates, setCoordinates] = useState({ latitude: "", longitude: "" });
  const [busy, setBusy] = useState(false);
  const [radius, setRadius] = useState(5000);
  const [selectedPlace, setSelectedPlace] = useState(null);

  const destAutoRef = useRef(null);
  const mapRef = useRef(null);

  const handleSearch = async () => {
    const place = isLoaded && destAutoRef.current?.getPlace();
    const lat = place?.geometry ? place.geometry.location.lat() : Number.parseFloat(coordinates.latitude);
    const lon = place?.geometry ? place.geometry.location.lng() : Number.parseFloat(coordinates.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      toast.error(isLoaded ? "Select a destination from the suggestions." : "Enter a valid latitude and longitude.");
      return;
    }
    setBusy(true);

    setDestLatLng({ lat, lng: lon });
    setSelectedPlace(null);

    const bodyData = {
      destination: { lat, lon },
      kinds: HIDDEN_KINDS.join(","),
      radius: Number(radius),
      limit: 50
    };

    try {
      const res = await apiFetch(`/trip/opentripplaces`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyData),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.message ?? "Attractions are unavailable.");
      if (!Array.isArray(data)) throw new Error("Unexpected attractions response.");

      const formatted = data
        .map((p) => {
          if (!p.location) return null;
          const plat = Number(p.location.lat);
          const plon = Number(p.location.lon);
          if (Number.isNaN(plat) || Number.isNaN(plon)) return null;

          const address = Object.values(p.address ?? {}).filter(Boolean).join(", ");

          return { ...p, location: { lat: plat, lng: plon }, address };
        })
        .filter(Boolean);

      setPlaces(formatted);

      if (mapRef.current && formatted.length > 0) {
        const bounds = new window.google.maps.LatLngBounds();
        formatted.forEach((p) => bounds.extend(p.location));
        bounds.extend({ lat, lng: lon });
        mapRef.current.fitBounds(bounds);
      }
    } catch (err) {
      toast.error(err.message);
      setPlaces([]);
    } finally {
      setBusy(false);
    }
  };

  const handleSidebarClick = (place) => {
    setSelectedPlace(place);
    if (mapRef.current) {
      mapRef.current.panTo(place.location);
      mapRef.current.setZoom(16);
    }
  };

  return (
    <div className="flex h-screen">
      {/* Sidebar */}
      <div className="w-80 p-4 border-r overflow-y-auto bg-gray-50">
        <h2 className="text-xl font-semibold mb-2 text-gray-800">Top Places to Visit</h2>

        {/* Selected location */}
        {destLatLng && (
          <div className="text-sm text-gray-600 mb-3">
            {destAutoRef.current?.getPlace()?.formatted_address || "Selected Location"}
          </div>
        )}

        {/* Radius Input */}
        <label className="block text-sm font-medium text-gray-700 mb-1">Radius (meters)</label>
        <input
          type="number"
          placeholder="5000"
          value={radius}
          onChange={(e) => setRadius(e.target.value)}
          className="w-full p-2 mb-3 border rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
        />

        {/* Autocomplete */}
        {isLoaded ? <Autocomplete onLoad={(auto) => (destAutoRef.current = auto)}>
          <input
            type="text"
            placeholder="Enter destination (select suggestion)"
            className="w-full p-2 mb-3 border rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </Autocomplete> : Object.keys(coordinates).map((field) => <label key={field} className="block text-sm capitalize">
          {field}<input type="number" value={coordinates[field]} step="any"
            onChange={(event) => setCoordinates({ ...coordinates, [field]: event.target.value })}
            className="w-full p-2 mb-3 border rounded-md" />
        </label>)}

        <button
          onClick={handleSearch}
          disabled={busy}
          className="w-full py-2 mb-4 bg-blue-600 text-white font-semibold rounded-md hover:bg-blue-700 transition"
        >
          {busy ? "Finding places..." : "Find Places"}
        </button>

        {places[0]?.attribution && <p className="mb-2 text-xs text-gray-600">{places[0].attribution}</p>}
        {/* Places List */}
        <div>
          {places.length === 0 && <div className="text-gray-500 text-sm">No places yet</div>}
          {places.map((p, i) => (
            <div
              key={i}
              onClick={() => handleSidebarClick(p)}
              className={`p-3 mb-2 rounded-md cursor-pointer transition ${
                selectedPlace === p ? "bg-blue-100" : "hover:bg-gray-100"
              }`}
            >
              <div className="font-semibold text-gray-800">{p.name}</div>
              <div className="text-sm text-gray-600">{p.address}</div>
              {p.image && (
                <img
                  src={p.image}
                  alt={p.name}
                  className="mt-2 w-full rounded-md border"
                />
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Map */}
      <div className="flex-1">
        {isLoaded && <GoogleMap
          mapContainerStyle={containerStyle}
          center={destLatLng || defaultCenter}
          zoom={destLatLng ? 12 : 5}
          onLoad={(map) => (mapRef.current = map)}
        >
          {destLatLng && (
            <Marker
              position={destLatLng}
              label={{
                text: `Radius: ${radius} m`,
                fontWeight: "bold",
                fontSize: "12px",
                color: "#1976d2",
              }}
            />
          )}

          {places.map((p, idx) => (
            <Marker
              key={idx}
              position={p.location}
              onClick={() => setSelectedPlace(p)}
              title={p.name}
            />
          ))}

          {selectedPlace && (
  <InfoWindow
    position={selectedPlace.location}
    onCloseClick={() => setSelectedPlace(null)}
  >
    <div className="max-w-xs">
      <strong className="block text-gray-800">{selectedPlace.name}</strong>
      <div className="text-sm text-gray-600">{selectedPlace.address}</div>
      {selectedPlace.image && (
        <img
          src={selectedPlace.image}
          alt={selectedPlace.name}
          className="mt-2 w-full rounded-md"
        />
      )}

      {/* View in Maps button */}
      <a
        href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(selectedPlace.address)}`}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-2 inline-block px-3 py-1 bg-blue-600 text-white rounded-md hover:bg-blue-700"
      >
        View in Maps
      </a>
    </div>
  </InfoWindow>
)}

        </GoogleMap>}
      </div>
    </div>
  );
}

export default function OpenTripPlaces() {
  return <OptionalMaps>{(isLoaded) => <OpenTripPlacesContent isLoaded={isLoaded} />}</OptionalMaps>;
}
