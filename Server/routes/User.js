import express from "express";
import { sendError } from "../utils/apiError.js";
import { signup, signin, verifyEmail } from "../controllers/Auth.js";
import { requestSchemas as schema, validate } from "../middlewares/validation.js";

export default function userRoutes(limit) {
  const router = express.Router();
  const byAccount = limit("account", (req) => req.body.email);
  router.post("/signup", validate(schema.signup), byAccount, signup);
  router.post("/signin", validate(schema.signin), byAccount, signin);
  router.head("/verify-email", (req, res) => sendError(res.set("Allow", "GET"), 405, "method_not_allowed", "Use GET to verify email."));
  router.get("/verify-email", validate(schema.verification, "query"), verifyEmail);
  return router;
}
