import { ConfigurationError } from "../config/env.js";

const errorHandler = (err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof ConfigurationError) {
        return res.status(503).json({ message: err.message });
    }
    if (Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
        return res.status(err.status).json({ message: "Invalid request." });
    }
    console.error("Unhandled application error.");
    return res.status(500).json({ message: "Something went wrong." });
};

export default errorHandler;
