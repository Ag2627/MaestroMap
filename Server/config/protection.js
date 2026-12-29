import { ConfigurationError, readEnv } from "./env.js";

export function intSetting(name, fallback, min, max, env) {
  const value = readEnv(name, env);
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw new ConfigurationError(`${name} must be an integer between ${min} and ${max}.`);
  }
  return Number(value);
}

export function readRatePolicies(env = process.env) {
  const seconds = intSetting("RATE_LIMIT_WINDOW_SECONDS", 60, 1, 3600, env);
  const policy = (name, fallback) => ({ windowMs: seconds * 1000, limit: intSetting(name, fallback, 1, 10000, env) });
  return {
    auth: policy("RATE_LIMIT_AUTH_MAX", 10),
    account: policy("RATE_LIMIT_ACCOUNT_MAX", 5),
    provider: policy("RATE_LIMIT_PROVIDER_MAX", 30),
    public: policy("RATE_LIMIT_PUBLIC_MAX", 90),
    photo: policy("RATE_LIMIT_PHOTO_MAX", 90),
    ticket: policy("RATE_LIMIT_PHOTO_TICKET_MAX", 12),
  };
}
