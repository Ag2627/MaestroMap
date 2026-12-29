import axios from "axios";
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

async function request(send, { signal: parent, mapStatus, ...options } = {}) {
  const timeout = providerDeadline();
  const deadline = AbortSignal.timeout(timeout);
  const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
  try {
    signal.throwIfAborted();
    const response = await send({ maxRedirects: 0, maxContentLength: 4 * 1024 * 1024, ...options, timeout, signal });
    signal.throwIfAborted();
    return response;
  } catch (error) {
    if (signal.aborted || ["ECONNABORTED", "ETIMEDOUT"].includes(error?.code)) {
      throw upstreamTimeout();
    }
    throw mapStatus?.(error?.response?.status) ?? upstreamFailure();
  }
}

export const providerHttp = {
  get: (url, options) => request((config) => axios.get(url, config), options),
  post: (url, data, options) => request((config) => axios.post(url, data, config), options),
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
  if (code === "configuration_missing") return 503;
  if (code === "provider_timeout") return 504;
  return 502;
}
