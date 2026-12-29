import { createHash, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import { requireEnv } from "../config/env.js";
import { intSetting } from "../config/protection.js";
import User from "../models/User.js";
import { hashPassword, matchPassword } from "../utils/hashPassword.js";
import { generateVerificationToken, readEmailConfig, sendVerificationEmail } from "../utils/email.js";
import { ApiError } from "../utils/apiError.js";

const accepted = "If verification is needed and the details match, a verification email will be sent.";
const digest = (token) => createHash("sha256").update(token).digest("hex");
let dummyHash;

function verificationDetails(token) {
  const ttl = intSetting("EMAIL_VERIFICATION_TTL_SECONDS", 86400, 60, 604800);
  return { verificationTokenHash: digest(token), verificationTokenExpiresAt: new Date(Date.now() + ttl * 1000) };
}

async function deliverVerification(user, token, config) {
  try {
    await sendVerificationEmail(user.email, user.fullname, token, config);
  } catch {
    console.error("Verification email delivery failed.");
  }
}

export async function signup(req, res) {
  const { fullname, email, password } = req.body;
  const config = readEmailConfig();
  const existing = await User.findOne({ email });
  if (existing) {
    if (await matchPassword(password, existing.password) && !existing.isVerified) {
      const token = generateVerificationToken();
      const user = await User.findOneAndUpdate(
        { _id: existing._id, isVerified: false, password: existing.password },
        { $set: verificationDetails(token), $unset: { verificationToken: 1 } },
        { new: true },
      );
      if (user) await deliverVerification(user, token, config);
    }
    return res.status(202).json({ message: accepted });
  }

  const token = generateVerificationToken();
  const hashedPassword = await hashPassword(password);
  let user;
  try {
    user = await User.create({ fullname, email, password: hashedPassword, ...verificationDetails(token) });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  if (user) await deliverVerification(user, token, config);
  return res.status(202).json({ message: accepted });
}

export async function signin(req, res) {
  const { email, password } = req.body;
  dummyHash ??= hashPassword(randomBytes(32).toString("hex"));
  const [user, fallbackHash] = await Promise.all([User.findOne({ email }), dummyHash]);
  const matches = await matchPassword(password, user?.password ?? fallbackHash);
  if (!matches || !user?.isVerified) {
    throw new ApiError(401, "invalid_credentials", "Check your email, password, and email verification status.");
  }

  const token = jwt.sign(
    { userid: user._id, email: user.email },
    requireEnv(["JWT_SECRET"]).JWT_SECRET,
    { algorithm: "HS256", expiresIn: "7d" },
  );
  res.json({ message: "Signin successful", token, user: { id: user._id, fullname: user.fullname, email: user.email } });
}

export async function verifyEmail(req, res) {
  const user = await User.findOneAndUpdate({
    isVerified: false,
    verificationTokenHash: digest(req.validated.query.token),
    verificationTokenExpiresAt: { $gt: new Date() },
  }, {
    $set: { isVerified: true },
    $unset: { verificationToken: 1, verificationTokenHash: 1, verificationTokenExpiresAt: 1 },
  });
  if (!user) throw new ApiError(400, "invalid_verification_token", "Invalid or expired verification link.");
  res.json({ message: "Email verified successfully." });
}
