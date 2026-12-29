import axios from "axios";
import { requireEnv } from "../config/env.js";

const photoEndpoint = "https://maps.googleapis.com/maps/api/place/photo";
const validReference = (reference) =>
  typeof reference === "string" && /^[A-Za-z0-9_-]{1,2048}$/.test(reference);

export function placePhotoPath(reference) {
  return validReference(reference) ? `/trip/place-photo?ref=${reference}` : null;
}

export async function servePlacePhoto(req, res) {
  const { ref } = req.query;
  if (!validReference(ref)) return res.status(400).json({ message: "Invalid place photo reference." });

  const { GOOGLE_MAPS_API_KEY } = requireEnv(["GOOGLE_MAPS_API_KEY"]);
  const options = {
    maxRedirects: 0,
    timeout: 5000,
    maxContentLength: 2 * 1024 * 1024,
    responseType: "arraybuffer",
  };

  try {
    let photo = await axios.get(photoEndpoint, {
      ...options,
      params: { maxwidth: 400, photo_reference: ref, key: GOOGLE_MAPS_API_KEY },
      validateStatus: (status) => status === 200 || [301, 302, 303, 307, 308].includes(status),
    });
    if (photo.status !== 200) {
      const redirect = new URL(photo.headers.location);
      if (redirect.protocol !== "https:" || redirect.username || redirect.password || redirect.port ||
          !/(^|\.)(googleusercontent\.com|gstatic\.com)$/.test(redirect.hostname)) {
        throw new Error("Unexpected photo redirect.");
      }
      photo = await axios.get(redirect.href, options);
    }
    const type = photo.headers["content-type"]?.split(";")[0];
    if (!type || !/^image\/(jpeg|png|webp|gif|avif)$/i.test(type)) {
      throw new Error("Unexpected photo content type.");
    }

    return res.set({ "Content-Type": type, "X-Content-Type-Options": "nosniff" }).send(photo.data);
  } catch {
    return res.status(502).json({ message: "Place photo unavailable." });
  }
}
