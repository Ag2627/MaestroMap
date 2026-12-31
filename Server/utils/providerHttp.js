import axios from "axios";
import { readProviders, readUpstreamLimits, permitsUpstream } from "../config/providers.js";
import { acquireUpstream } from "../services/upstreamAdmission.js";
import { ConfigurationError } from "../config/env.js";
import { intSetting } from "../config/protection.js";
import { ApiError } from "./apiError.js";

export function providerDeadline() {
  return intSetting("PROVIDER_TIMEOUT_MS", 8000, 50, 30000);
}

export function upstreamFailure() {
  return new ApiError(502, "provider_failure", "Travel provider unavailable.");
}

export function upstreamTimeout() {
  return new ApiError(504, "provider_timeout", "Travel provider timed out.");
}

export function asProviderError(error) {
  if (error instanceof ConfigurationError || error instanceof ApiError) return error;
  return upstreamFailure();
}

function upstreamScope(url) {
  const { hostname, pathname } = new URL(url);
  if (hostname === "api.open-meteo.com" || hostname === "geocoding-api.open-meteo.com") return "open_meteo";
  if (hostname === "api.heigit.org" && pathname.startsWith("/openrouteservice/v2/directions/")) return "openrouteservice";
  if (hostname === "api.openweathermap.org") return "open_weather";
  if (hostname === "routes.googleapis.com") return "google_routes";
  if (hostname === "maps.googleapis.com") return pathname.endsWith("/photo") ? "google_photos" : "google_places";
  if (/(^|\.)(googleusercontent\.com|gstatic\.com)$/.test(hostname)) return "google_photos";
  if (hostname === "app.ticketmaster.com") return "ticketmaster";
  if (hostname === "api.opentripmap.com") return pathname.includes("/places/xid/") ? "opentripmap_detail" : "opentripmap";
  if (hostname === "api.travelpayouts.com") return "travelpayouts";
  if (hostname === "generativelanguage.googleapis.com") return "gemini";
  throw new ApiError(503, "provider_unavailable", "This upstream provider is not enabled.");
}

export async function runUpstream(scope, action, signal) {
  const providers = readProviders();
  if (!permitsUpstream(scope, providers)) {
    throw new ApiError(503, "provider_disabled", "This provider is disabled in the zero-cost profile.");
  }
  const limits = readUpstreamLimits(process.env, providers);
  signal?.throwIfAborted();
  const release = limits && await acquireUpstream(scope, limits[scope]);
  try {
    signal?.throwIfAborted();
    return await action();
  } finally {
    if (release) await release();
  }
}

const outstanding = new Map();

function sharedForecast(key, start, signal) {
  let entry = outstanding.get(key);
  if (!entry) {
    if (outstanding.size >= 100) return start(signal);
    const controller = new AbortController();
    entry = { controller, listeners: 0, task: start(controller.signal) };
    outstanding.set(key, entry);
    const forget = () => { if (outstanding.get(key) === entry) outstanding.delete(key); };
    entry.task.then(forget, forget);
  }
  entry.listeners++;
  let abort;
  return new Promise((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    entry.task.then(resolve, reject);
  }).finally(() => {
    signal.removeEventListener("abort", abort);
    if (--entry.listeners === 0 && outstanding.get(key) === entry) {
      outstanding.delete(key);
      entry.controller.abort();
    }
  });
}

async function request(method, url, data, { signal: parent, mapStatus, ...options } = {}) {
  const timeout = providerDeadline();
  const deadline = AbortSignal.timeout(timeout);
  const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
  const scope = upstreamScope(url);
  const send = (upstreamSignal) => runUpstream(scope, () => {
    const config = { maxRedirects: 0, maxContentLength: 4 * 1024 * 1024, ...options, timeout, signal: upstreamSignal };
    return method === "get" ? axios.get(url, config) : axios.post(url, data, config);
  }, upstreamSignal);
  try {
    signal.throwIfAborted();
    if (scope === "open_weather" && readProviders().zeroCost && !new URL(url).pathname.startsWith("/geo/")) {
      throw new ApiError(503, "provider_disabled", "This provider product is disabled in the zero-cost profile.");
    }
    const result = await (scope === "open_meteo" && method === "get"
      ? sharedForecast(JSON.stringify([url, options.params]), send, signal) : send(signal));
    signal.throwIfAborted();
    return result;
  } catch (error) {
    if (signal.aborted || ["ECONNABORTED", "ETIMEDOUT"].includes(error?.code)) throw upstreamTimeout();
    if (error instanceof ApiError || error instanceof ConfigurationError) throw error;
    throw mapStatus?.(error?.response?.status) ?? upstreamFailure();
  }
}

export const providerHttp = {
  get: (url, options) => request("get", url, undefined, options),
  post: (url, data, options) => request("post", url, data, options),
};

export function agentFailure(agent, error) {
  const issue = asProviderError(error);
  return {
    agent,
    status: "error",
    code: issue instanceof ConfigurationError ? "configuration_missing" : issue.code,
    error_message: issue.message,
  };
}

export function agentHttpStatus(code) {
  if (code === "provider_quota_exhausted") return 429;
  if (["configuration_missing", "provider_quota_unavailable", "provider_disabled"].includes(code)) return 503;
  if (code === "provider_timeout") return 504;
  return 502;
}
