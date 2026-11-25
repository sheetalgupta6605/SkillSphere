import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";

const AuthContext = createContext(null);
const TOKEN_KEY = "skillsphere_token";

function readToken() {
  return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);
}

function saveToken(token, remember) {
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
  (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState("");

  async function restoreSession() {
    if (!readToken()) {
      setUser(null);
      setSessionError("");
      setLoading(false);
      return;
    }
    setLoading(true);
    setSessionError("");
    try {
      const currentUser = await api("/api/auth/me");
      setUser(currentUser);
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        localStorage.removeItem(TOKEN_KEY);
        sessionStorage.removeItem(TOKEN_KEY);
        setUser(null);
      } else {
        // Keep a potentially valid token on server errors and connection failures.
        setUser(null);
        setSessionError(error.message || "Unable to verify your session. Try again.");
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const clearExpiredSession = () => setUser(null);
    window.addEventListener("skillsphere:unauthorized", clearExpiredSession);
    return () => window.removeEventListener("skillsphere:unauthorized", clearExpiredSession);
  }, []);

  useEffect(() => {
    restoreSession();
  }, []);

  async function login(credentials, remember = false) {
    const result = await api("/api/auth/login", { method: "POST", body: JSON.stringify(credentials) });
    saveToken(result.access_token, remember);
    setSessionError("");
    setUser(result.user);
    return result.user;
  }

  async function register(details) {
    const payload = {
      full_name: details.full_name,
      email: details.email,
      password: details.password,
      confirm_password: details.confirm_password,
      contact_number: details.contact_number || null,
    };
    const endpoint = details.role === "recruiter"
      ? "/api/auth/register/recruiter"
      : "/api/auth/register/candidate";
    if (details.role === "recruiter") {
      payload.company_name = details.company_name;
      payload.company_website = details.company_website || null;
      payload.company_location = details.company_location;
    }
    return api(endpoint, { method: "POST", body: JSON.stringify(payload) });
  }

  async function logout() {
    try {
      if (readToken()) await api("/api/auth/logout", { method: "POST" });
    } catch {
      // Clear this browser session even when the server is already unreachable.
    } finally {
      localStorage.removeItem(TOKEN_KEY);
      sessionStorage.removeItem(TOKEN_KEY);
      setSessionError("");
      setUser(null);
    }
  }

  const value = useMemo(() => ({ user, setUser, loading, sessionError, retrySession: restoreSession, login, register, logout }), [user, loading, sessionError]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider");
  return context;
}


