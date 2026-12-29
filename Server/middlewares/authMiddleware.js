import { ConfigurationError, requireEnv } from "../config/env.js";
// middleware/authMiddleware.js
import jwt from 'jsonwebtoken';

export const protect = (req, res, next) => {
  let token;

  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    try {
      token = req.headers.authorization.split(' ')[1];

      const decoded = jwt.verify(token, requireEnv(["JWT_SECRET"]).JWT_SECRET);

      // Attach the user's payload (which should include the id) to the request
      req.user = decoded;

      next();
    } catch (error) {
      if (error instanceof ConfigurationError) return next(error);
      return res.status(401).json({ message: 'Not authorized, token failed' });
    }
  }

  if (!token) {
    return res.status(401).json({ message: 'Not authorized, no token' });
  }
};