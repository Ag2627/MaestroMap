import { useRef } from "react";
import { Autocomplete } from "@react-google-maps/api";

export default function PlaceField({ name, label, value, onChange, isLoaded, city, inputClass }) {
  const autocomplete = useRef(null);
  const input = <input id={name} className={inputClass} value={value.name} required maxLength={160}
    onChange={(event) => onChange({ name: event.target.value })} />;
  return (
    <div className="space-y-2">
      <label htmlFor={name} className="font-medium text-gray-700">{label}</label>
      {isLoaded ? <Autocomplete onLoad={(instance) => { autocomplete.current = instance; }}
        options={{ ...(city && { types: ["(cities)"] }), fields: ["formatted_address", "geometry", "name"] }}
        onPlaceChanged={() => {
          const place = autocomplete.current?.getPlace();
          const point = place?.geometry?.location;
          const placeName = place?.formatted_address || place?.name;
          if (point && placeName) onChange({ name: placeName, coordinates: { latitude: point.lat(), longitude: point.lng() } });
        }}>{input}</Autocomplete> : input}
    </div>
  );
}
