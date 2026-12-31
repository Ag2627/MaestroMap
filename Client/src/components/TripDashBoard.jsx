import toast from "react-hot-toast";
import { useState, useRef } from "react";
import { Autocomplete } from "@react-google-maps/api";
import { Link } from "react-router-dom";
import OptionalMaps from "./OptionalMaps";
import { fetchRoutes, calculateCost, getModeIcon } from "./tripUtils";

function TripDashboardContent({ isLoaded }) {

  const [routes, setRoutes] = useState([]);
  const [findingRoutes, setFindingRoutes] = useState(false);
  const [mode, setMode] = useState("PERSONAL");
  const [subMode, setSubMode] = useState("4W");

  const originAutoRef = useRef(null); // Autocomplete instance
  const destAutoRef = useRef(null);   // Autocomplete instance
  const originInputRef = useRef(null); // <input>
  const destInputRef = useRef(null);   // <input>

  const handlePlanTrip = async () => {
    if (!originAutoRef.current || !destAutoRef.current) return;

    const originPlace = originAutoRef.current.getPlace();
    const destPlace = destAutoRef.current.getPlace();

    const origin = originPlace?.formatted_address || originInputRef.current.value;
    const destination = destPlace?.formatted_address || destInputRef.current.value;

    if (!origin || !destination) return;

    setFindingRoutes(true);
    try {
      setRoutes(await fetchRoutes(origin, destination));
    } catch (error) {
      setRoutes([]);
      toast.error(error.message);
    } finally {
      setFindingRoutes(false);
    }
  };

  if (!isLoaded) return <p className="p-6">This view requires Google Maps access. <Link className="underline" to="/findroutes">Open the route planner</Link> for typed locations.</p>;

  return (
    <div className="flex flex-col gap-2 p-4 w-1/2">
      {/* Origin */}
      <Autocomplete onLoad={(auto) => (originAutoRef.current = auto)}>
        <input
          ref={originInputRef}
          placeholder="Origin"
          className="border p-2 rounded w-full"
        />
      </Autocomplete>

      {/* Destination */}
      <Autocomplete onLoad={(auto) => (destAutoRef.current = auto)}>
        <input
          ref={destInputRef}
          placeholder="Destination"
          className="border p-2 rounded w-full"
        />
      </Autocomplete>

      {/* Mode selection */}
      <select
        value={mode}
        onChange={(e) => {
          const val = e.target.value;
          setMode(val);
          if (val === "PERSONAL") setSubMode("4W");
          else if (val === "TRANSIT") setSubMode("BUS");
          else if (val === "CAR_BOOKING") setSubMode("CAR_BOOKING");
        }}
        className="border p-2 rounded w-full"
      >
        <option value="PERSONAL">Personal</option>
        <option value="TRANSIT">Transit</option>
        <option value="CAR_BOOKING">Car Booking</option>
      </select>

      {/* SubMode selection */}
      {mode === "PERSONAL" && (
        <select
          value={subMode}
          onChange={(e) => setSubMode(e.target.value)}
          className="border p-2 rounded w-full"
        >
          <option value="4W">4-Wheeler</option>
          <option value="BIKE">Bike</option>
        </select>
      )}

      {mode === "TRANSIT" && (
        <select
          value={subMode}
          onChange={(e) => setSubMode(e.target.value)}
          className="border p-2 rounded w-full"
        >
          <option value="BUS">Bus</option>
          <option value="SLEEPER">Train - Sleeper</option>
          <option value="3AC">Train - 3AC</option>
        </select>
      )}

      {mode === "CAR_BOOKING" && (
        <select
          value={subMode}
          onChange={(e) => setSubMode(e.target.value)}
          className="border p-2 rounded w-full"
        >
          <option value="CAR_BOOKING">Car Booking</option>
        </select>
      )}

      <button
        onClick={handlePlanTrip}
        disabled={findingRoutes}
        className="bg-blue-500 text-white p-2 rounded w-full mt-2"
      >
        {findingRoutes ? "Finding routes..." : "Find Routes"}
      </button>

      {/* Routes list */}
      <div className="mt-4 flex flex-col gap-2">
        {!findingRoutes && routes.length === 0 && <p>No routes found.</p>}
        {routes.map((r) => {
          const { minCost, maxCost } = calculateCost(r.distance, mode, subMode);
          return (
            <div key={r.id} className="p-2 border rounded">
              <p>{getModeIcon(subMode)} Driving route {r.id + 1}</p>
              <p>
                Distance: {(r.distance / 1000).toFixed(2)} km, Duration: {Math.round(r.duration / 60)} mins
              </p>
              <p>Cost estimate using driving distance: ₹{minCost} - ₹{maxCost}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function TripDashboard() {
  return <OptionalMaps>{(isLoaded) => <TripDashboardContent isLoaded={isLoaded} />}</OptionalMaps>;
}
