import { createHmac, timingSafeEqual } from "node:crypto";
import { requireEnv } from "../config/env.js";
import { intSetting } from "../config/protection.js";
import { ApiError } from "../utils/apiError.js";
import { providerDeadline, providerHttp, upstreamFailure } from "../utils/providerHttp.js";

const photoEndpoint = "https://maps.googleapis.com/maps/api/place/photo";
const validReference = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,2048}$/.test(value);
const signature = (ref, exp) => createHmac("sha256", requireEnv(["JWT_SECRET"]).JWT_SECRET)
  .update(`maestromap:place-photo:${ref}:${exp}`).digest();

export function placePhotoPath(ref) {
  if (!validReference(ref)) return null;
  const ttl = intSetting("PHOTO_TTL_SECONDS", 300, 30, 900);
  const exp = Math.floor(Date.now() / 1000) + ttl;
  return `/trip/place-photo?ref=${ref}&exp=${exp}&sig=${signature(ref, exp).toString("hex")}`;
}

export function authorizePlacePhoto(req, res, next) {
  const { ref, exp, sig } = req.validated.query;
  if (exp <= Math.floor(Date.now() / 1000) || !timingSafeEqual(signature(ref, exp), Buffer.from(sig, "hex"))) {
    throw new ApiError(403, "invalid_photo_link", "Place photo link is invalid or expired.");
  }
  next();
}

export async function servePlacePhoto(req, res) {
  const { ref } = req.validated.query;
  const { GOOGLE_MAPS_API_KEY } = requireEnv(["GOOGLE_MAPS_API_KEY"]);
  const options = {
    signal: AbortSignal.timeout(providerDeadline()),
    maxContentLength: 2 * 1024 * 1024,
    responseType: "arraybuffer",
  };
  let photo = await providerHttp.get(photoEndpoint, {
    ...options,
    params: { maxwidth: 400, photo_reference: ref, key: GOOGLE_MAPS_API_KEY },
    validateStatus: (status) => status === 200 || [301, 302, 303, 307, 308].includes(status),
  });
  if (photo.status !== 200) {
    const target = photo.headers.location;
    if (!target || !URL.canParse(target)) throw upstreamFailure();
    const redirect = new URL(target);
    if (redirect.protocol !== "https:" || redirect.username || redirect.password || redirect.port ||
        !/(^|\.)(googleusercontent\.com|gstatic\.com)$/.test(redirect.hostname)) throw upstreamFailure();
    photo = await providerHttp.get(redirect.href, options);
  }
  const type = photo.headers["content-type"]?.split(";")[0];
  if (!type || !/^image\/(jpeg|png|webp|gif|avif)$/i.test(type)) throw upstreamFailure();
  res.set({ "Content-Type": type, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" }).send(photo.data);
}
