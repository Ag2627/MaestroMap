import jwt from "jsonwebtoken";
import { requireEnv } from "../config/env.js";
import { sendError } from "../utils/apiError.js";

export function protect(req, res, next) {
  const match = /^Bearer ([^\s]+)$/i.exec(req.get("Authorization") || "");
  if (match) {
    const { JWT_SECRET } = requireEnv(["JWT_SECRET"]);
    try {
      const decoded = jwt.verify(match[1], JWT_SECRET, { algorithms: ["HS256"] });
      if (Number.isFinite(decoded.exp) && typeof decoded.userid === "string" && /^[a-f\d]{24}$/i.test(decoded.userid)) {
        req.user = { userid: decoded.userid.toLowerCase(), email: decoded.email };
        return next();
      }
    } catch {
      // Invalid or expired credentials share one response.
    }
  }
  res.set("WWW-Authenticate", "Bearer");
  return sendError(res, 401, "authentication_required", "Sign in to continue.");
}
