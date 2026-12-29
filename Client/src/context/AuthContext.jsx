import { createContext, useState, useContext, useEffect } from "react";
import { SESSION_EXPIRED_EVENT } from "../lib/api";

const AuthContext = createContext(null);

function readSession() {
  const token = localStorage.getItem("token");
  try {
    const profile = JSON.parse(localStorage.getItem("user"));
    return token && profile ? { ...profile, token } : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(readSession);

  useEffect(() => {
    const refresh = () => setUser(readSession());
    window.addEventListener(SESSION_EXPIRED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(SESSION_EXPIRED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);

  const login = (data) => {
    localStorage.setItem("token", data.token);
    localStorage.setItem("user", JSON.stringify(data.user));
    setUser({ ...data.user, token: data.token });
  };

  const logout = () => {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    setUser(null);
  };

  return <AuthContext.Provider value={{ user, login, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
