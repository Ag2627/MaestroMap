import { apiFetch, apiPost, resolvePlacePhoto } from "../lib/api";
import { useState, useRef } from "react";
import { Autocomplete } from "@react-google-maps/api";
import OptionalMaps from "../components/OptionalMaps";
import { useAuth } from "../context/useAuth";
import { Link } from "react-router-dom";
import toast from "react-hot-toast";
import { FaMapMarkerAlt, FaCalendarAlt, FaBookOpen, FaPlaneDeparture, FaCar } from "react-icons/fa"
import CalendarExport from "./CalendarExport";

import ItineraryDisplay from "./ItineraryDisplay"; 
import { Button } from '../components/ui/button';

const PLACES_TYPES = ["museum", "art_gallery", "park", "tourist_attraction", "zoo", "aquarium", "landmark"];
const HOTELS_TYPES = ["hotel", "motel", "lodging"];
const FOOD_TYPES = ["restaurant", "cafe", "bakery", "bar"];
const UNWANTED_PLACE_TYPES = new Set(["school", "college", "university", "bank", "atm", "finance", "post_office"]);
const UNWANTED_PLACE_KEYWORDS = ["school", "bank", "atm", "college", "university", "post office"];

function ItineraryGeneratorContent({ isLoaded }) {
  // --- UNIFIED STATE from both components ---
  const [days, setDays] = useState(3);
  const [importType, setImportType] = useState('intermediate');
  const [itinerary, setItinerary] = useState(null);
  const [topPlaces, setTopPlaces] = useState([]);
  const [topHotels, setTopHotels] = useState([]);
  const [topFood, setTopFood] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedId, setSavedId] = useState(null);
  const [plannedDestination, setPlannedDestination] = useState("");
  const [typedDestination, setTypedDestination] = useState("");
  const [attribution, setAttribution] = useState(null);
  const saving = useRef(false);

  const destAutoRef = useRef(null);
  const { user } = useAuth();

  // --- HELPER FUNCTION to fetch nearby places with updated filtering ---
  const fetchPlaces = async (place, types, limit) => {
    if (!place?.geometry) return [];
    const { lat, lng } = place.geometry.location;
    const bodyData = {
      destination: { lat: lat(), lon: lng() },
      radius: 10000,
      types: types.join(","),
      limit,
    };
    try {
      const res = await apiFetch(`/trip/googleplaces`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyData),
      });
      const data = await res.json();
      return Array.isArray(data)
        ? data
            // Updated: Add the robust filtering logic here.
            .filter(p => {
              // First, filter out by place type
              const hasUnwantedType = p.types && p.types.some(type => UNWANTED_PLACE_TYPES.has(type));
              if (hasUnwantedType) {
                return false;
              }

              // Second, filter out if the name contains unwanted keywords
              const nameLower = p.name.toLowerCase();
              const hasUnwantedKeyword = UNWANTED_PLACE_KEYWORDS.some(keyword => nameLower.includes(keyword));
              if (hasUnwantedKeyword) {
                return false;
              }

              // If it passes both checks, keep it
              return true;
            })
            .sort((a, b) => (b.reviews || 0) - (a.reviews || 0))
        : [];
    } catch (err) {
      console.error("Fetch places error:", err);
      return [];
    }
  };


  // --- MAIN HANDLER to generate everything ---
  const handlePlanTrip = async () => {
    const place = isLoaded && destAutoRef.current?.getPlace();
    const name = place?.geometry ? place.name : typedDestination.trim();
    if (!name) {
      toast.error("Enter a destination or select a location from the suggestions.");
      return;
    }

    setIsLoading(true);
    setItinerary(null);
    setSavedId(null);
    setPlannedDestination(name);
    setAttribution(null);
    setTopPlaces([]);
    setTopHotels([]);
    setTopFood([]);

    const destination = {
      name,
      ...(place?.geometry && { lat: place.geometry.location.lat(), lng: place.geometry.location.lng() }),
    };

    // Use a toast promise for the entire planning process
    const planPromise = Promise.allSettled([
      apiFetch(`/itinerary/generate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ destination, days, importType }),
      }).then(async (res) => {
        const data = await res.json();
        if (!res.ok || !Array.isArray(data.itinerary)) throw new Error(data.message ?? "Itinerary generation is unavailable.");
        return data;
      }),
      fetchPlaces(place, PLACES_TYPES, 50),
      fetchPlaces(place, HOTELS_TYPES, 50),
      fetchPlaces(place, FOOD_TYPES, 50),
    ]).then(([generated, ...nearby]) => {
      if (generated.status === "rejected") throw generated.reason;
      return [generated.value, ...nearby.map((result) => result.status === "fulfilled" ? result.value : [])];
    });

    toast.promise(planPromise, {
      loading: 'Planning your adventure...',
      success: ([itineraryData, places, hotels, food]) => {
        setItinerary(itineraryData.itinerary);
        setAttribution(itineraryData.attribution ?? null);
        setTopPlaces(places.slice(0, 15));
        setTopHotels(hotels.slice(0, 15));
        setTopFood(food.slice(0, 15));
        setIsLoading(false);
        return 'Your trip is ready!';
      },
      error: (err) => {
        console.error("Trip planning error:", err);
        setIsLoading(false);
        return `Error: ${err.message}`;
      },
    });
  };

  // --- SAVE HANDLER (now with toasts) ---
  const handleSaveItinerary = async () => {
    if (!itinerary || !user || savedId || saving.current) return;
    saving.current = true;

    setIsSaving(true);

    try {
      const saved = await toast.promise(apiPost("/itinerary/save", {
        destinationName: plannedDestination, itineraryData: itinerary,
      }), {
        loading: "Saving to My Trips...",
        success: "Itinerary saved successfully!",
        error: (error) => error.message,
      });
      setSavedId(saved.id);
    } catch {
      // The toast shows the API error.
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  };

  // --- Reusable render function for place cards ---
  const renderPlace = (p, i) => (
    <div
      key={i}
      className="p-3 mb-2 rounded-md border bg-white transition flex-shrink-0 w-72 mr-4 hover:shadow-md"
    >
      <div className="font-semibold text-gray-800 truncate">{p.name}</div>
      <div className="text-sm text-gray-600 truncate">{p.address}</div>
      <div className="text-sm text-yellow-600 my-1">
        ⭐ {p.rating || "N/A"} ({p.reviews || 0} reviews)
      </div>
      {p.photo && <img src={resolvePlacePhoto(p.photo)} alt={p.name} className="mt-2 w-full h-40 object-cover rounded-md border" />}
      <button
        onClick={() => {
          const query = encodeURIComponent(`${p.name}, ${p.address}`);
          const url = `https://www.google.com/maps/search/?api=1&query=${query}`;
          window.open(url, "_blank");
        }}
        className="mt-3 w-full py-2 bg-blue-600 text-white font-semibold text-sm rounded-md hover:bg-blue-700 transition"
      >
        View in Maps
      </button>
    </div>
  );


  // --- RENDER LOGIC ---

  if (!user) {
    // --- LOGIN PROMPT ---
    return (
      <div className="p-6 bg-gray-100 min-h-screen flex items-center justify-center">
        <div className="text-center bg-white p-10 rounded-lg shadow-lg">
          <h1 className="text-3xl font-bold text-gray-800 mb-4">Access Denied</h1>
          <p className="text-gray-600 mb-6">Please log in to use the Trip Planner and save your trips.</p>
          <Link to="/signin">
            <Button className="bg-blue-600 hover:bg-blue-700 text-white font-semibold px-6 py-2 rounded-md">
              Sign In
            </Button>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center w-full min-h-screen p-4 md:p-8 bg-gradient-to-br from-orange-50 via-white to-orange-100">
      <div className="w-full max-w-6xl space-y-8">
        <div className="bg-white/90 backdrop-blur-sm border border-orange-200 shadow-lg rounded-2xl p-8 mb-6">

          {/* Header Section */}
          <div className="text-center space-y-2 mb-8">
            <h1 className="text-4xl font-bold bg-gradient-to-r from-orange-500 to-orange-700 bg-clip-text text-transparent">
              Standalone Itinerary Planner
            </h1>
            <p className="text-gray-700 text-lg">
              Craft your perfect journey in seconds.
            </p>
          </div>

          {/* Form Inputs Section */}
          <div className="grid grid-cols-1 md:grid-cols-5 gap-6 items-end">
            {/* Destination Input */}
            <div className="md:col-span-3 space-y-2">
              <label className="font-medium text-gray-700 flex items-center gap-2">
                <FaMapMarkerAlt className="text-orange-500" />
                Destination
              </label>
              {isLoaded ? <Autocomplete onLoad={(auto) => (destAutoRef.current = auto)}>
                <input
                  type="text"
                  placeholder="Enter a city, e.g., Rome, Italy"
                  className="w-full p-3 border border-orange-300 rounded-lg focus:ring-2 focus:ring-orange-400 focus:border-orange-400 transition"
                />
              </Autocomplete> : <input aria-label="Destination" value={typedDestination}
                onChange={(event) => setTypedDestination(event.target.value)} placeholder="City, region, country"
                className="w-full p-3 border border-orange-300 rounded-lg" />}
              {!isLoaded && <p className="text-sm text-gray-600">Typed destinations need the configured OpenTripMap itinerary provider.</p>}
            </div>

            {/* Number of Days Input */}
            <div className="md:col-span-2 space-y-2">
              <label className="font-medium text-gray-700 flex items-center gap-2">
                <FaCalendarAlt className="text-orange-500" />
                Duration
              </label>
              <select
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
                className="w-full p-3 border border-orange-300 rounded-lg focus:ring-2 focus:ring-orange-400 focus:border-orange-400 transition"
              >
                {[1, 2, 3, 4, 5, 6, 7].map(d => <option key={d} value={d}>{d} Day{d > 1 && 's'}</option>)}
              </select>
            </div>
          </div>

          {/* Travel Style Input */}
          <div className="space-y-2">
            <label className="font-medium text-gray-700 flex items-center gap-2">
              <FaCar className="text-orange-500" />
              Travel Style
            </label>
            <select
              value={importType}
              onChange={(e) => setImportType(e.target.value)}
              className="w-full p-3 border border-orange-300 rounded-lg focus:ring-2 focus:ring-orange-400 focus:border-orange-400 transition"
            >
              <option value="cheap">Budget-Friendly</option>
              <option value="intermediate">Balanced</option>
              <option value="luxury">Luxury</option>
            </select>

          </div>


          {/* Action Buttons Section */}
          <div className="mt-8 flex flex-col sm:flex-row gap-4">
            {/* Primary Action: Plan My Trip */}
            <button
              onClick={handlePlanTrip}
              disabled={isLoading || isSaving}
              className="flex-grow w-full text-lg py-3 px-6 bg-orange-500 text-white font-bold rounded-lg hover:bg-orange-600 hover:shadow-xl hover:-translate-y-1 transform transition-all duration-300 disabled:bg-gray-400 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              <FaPlaneDeparture />
              {isLoading ? "Planning..." : "Plan My Trip"}
            </button>

            {/* Secondary Action: My Trips */}
            <Link to="/my-trips" className="w-full sm:w-auto">
              <button className="w-full text-lg py-3 px-6 bg-white border-2 border-orange-500 text-orange-500 font-bold rounded-lg hover:bg-orange-500 hover:text-white transition-all duration-300 flex items-center justify-center gap-2">
                <FaBookOpen />
                My Trips
              </button>
            </Link>
          </div>
        </div>

        {/* --- DYNAMIC CONTENT SECTION --- */}
        {itinerary && (
          <div className="space-y-8">
            {/* --- ITINERARY & ACTIONS --- */}
            <div>
              {attribution && <p className="text-sm text-gray-600">{attribution} Provider visits are available in this plan only.</p>}
              <ItineraryDisplay
                itinerary={itinerary}
                destinationName={plannedDestination}
              />
              <div className="bg-white p-6 rounded-b-lg shadow-lg -mt-2 space-y-4">
                {/* Save to My Trips */}
                <button
                  onClick={handleSaveItinerary}
                  disabled={isSaving || Boolean(savedId)}
                  className="w-full py-3 bg-green-600 text-white font-semibold rounded-md hover:bg-green-700 transition disabled:bg-green-300"
                >
                  {isSaving ? "Saving..." : savedId ? "Saved to My Trips" : "Save This Itinerary to My Trips"}
                </button>

                {savedId ? <CalendarExport ownerId={user.id} trip={{
                  _id: savedId, destinationName: plannedDestination, itineraryData: itinerary,
                }} /> : <p className="text-sm text-gray-600">Save this itinerary to review dates and export it to Google Calendar.</p>}
              </div>
            </div>


            {/* --- PLACES EXPLORER --- */}
            <div className="bg-white p-8 rounded-lg shadow-lg">
              <h2 className="text-3xl font-bold text-gray-800 mb-6 text-center">Explore Your Destination</h2>
              <div>
                <h3 className="text-xl font-semibold my-4 text-gray-800">Top Places to Visit</h3>
                {topPlaces.length > 0 ? (
                  <div className="flex overflow-x-auto pb-4">{topPlaces.map(renderPlace)}</div>
                ) : <div className="text-gray-500 text-sm">No recommended places found.</div>}
              </div>
              <div>
                <h3 className="text-xl font-semibold my-4 text-gray-800">Top Hotels</h3>
                {topHotels.length > 0 ? (
                  <div className="flex overflow-x-auto pb-4">{topHotels.map(renderPlace)}</div>
                ) : <div className="text-gray-500 text-sm">No recommended hotels found.</div>}
              </div>
              <div>
                <h3 className="text-xl font-semibold my-4 text-gray-800">Top Food Places</h3>
                {topFood.length > 0 ? (
                  <div className="flex overflow-x-auto pb-4">{topFood.map(renderPlace)}</div>
                ) : <div className="text-gray-500 text-sm">No recommended food places found.</div>}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function ItineraryGenerator() {
  return <OptionalMaps>{(isLoaded) => <ItineraryGeneratorContent isLoaded={isLoaded} />}</OptionalMaps>;
}
