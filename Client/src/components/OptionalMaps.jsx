import { Autocomplete, useJsApiLoader } from "@react-google-maps/api";
import { mapsLibraries } from "../lib/planner";

function MapsLoader({ apiKey, children }) {
  const { isLoaded, loadError } = useJsApiLoader({ googleMapsApiKey: apiKey, libraries: mapsLibraries });
  return children(isLoaded && !loadError);
}

export default function OptionalMaps({ children }) {
  const key = import.meta.env.VITE_GOOGLE_MAPS_API_KEY?.trim();
  if (!key || /^<.*>$/.test(key)) return children(false);
  return <MapsLoader apiKey={key}>{children}</MapsLoader>;
}

export function OptionalAutocomplete({ ready, children }) {
  return ready ? <Autocomplete>{children}</Autocomplete> : children;
}
