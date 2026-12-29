export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function sendError(res, status, code, message, fields = {}) {
  return res.status(status).json({ success: false, code, message, error: message, ...fields });
}
