import { createContext, useContext, useState, useEffect, ReactNode } from "react";
import api, { endSession } from "@/utils/api";
import { jwtDecode } from "jwt-decode";
import { clearUserStorage, LAST_USER_KEY } from "@/utils/userStorage";

export type UserRole = "admin" | "editor" | "viewer";

export interface AppUser {
  id: string;
  username: string;
  role: UserRole;
  // The owner's account is the owner's to change (D-03).
  isOwner?: boolean;
}

interface AuthContextType {
  user: AppUser | null;
  login: (username: string, password: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => void;
  isLoading: boolean;
}

const AuthContext = createContext<AuthContextType | null>(null);

const ACCESS_KEY = "gst_access_token";
const REFRESH_KEY = "gst_refresh_token";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // The role as the server has it now (D-32): the token's is the one at login, so a role changed since showed only
  // after logging in again. Until it answers, the token's stands.
  const loadProfile = async () => {
    try {
      const { data } = await api.get("profile/");
      // Only for the person still signed in: an answer that arrives after someone else signed in is theirs, not this
      // one's (review of G7).
      setUser((current) => current && String(data.id) === String(current.id) ? {
        ...current,
        username: data.username || current.username,
        role: (data.role as UserRole) || current.role,
        isOwner: !!data.is_owner,
      } : current);
    } catch {
      // Offline or signed out: the token's role stands.
    }
  };

  useEffect(() => {
    // Attempt to hydrate user from token on startup
    const accessToken = localStorage.getItem(ACCESS_KEY);
    if (accessToken) {
      try {
        const decoded = jwtDecode<{ user_id: string; username?: string; full_name?: string; role?: string }>(accessToken);
        setUser({ id: decoded.user_id, username: decoded.username || decoded.full_name || "User", role: (decoded.role as UserRole) || "viewer" });
        // Known from now on, so another person signing in after this session runs out is told apart (D-17).
        if (!localStorage.getItem(LAST_USER_KEY)) localStorage.setItem(LAST_USER_KEY, String(decoded.user_id));
        void loadProfile();
      } catch (e) {
        localStorage.removeItem(ACCESS_KEY);
        localStorage.removeItem(REFRESH_KEY);
      }
    }
    setIsLoading(false);
  }, []);

  // Another tab signed someone else in, or signed this person out: this tab's screen is the last person's, and its
  // bill form would keep writing their draft (review of G7). A token refreshed for the same person is no change.
  useEffect(() => {
    if (!user) return;
    const onStorage = (e: StorageEvent) => {
      const signedOut = e.key === null || (e.key === ACCESS_KEY && !e.newValue);
      const someoneElse = e.key === LAST_USER_KEY && e.newValue !== String(user.id);
      if (signedOut || someoneElse) {
        setUser(null);
        window.location.href = "/login";
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [user]);

  const login = async (username: string, password: string) => {
    try {
      const response = await api.post("token/", { username, password });
      
      const { access, refresh } = response.data;
      localStorage.setItem(ACCESS_KEY, access);
      localStorage.setItem(REFRESH_KEY, refresh);

      const decoded = jwtDecode<{ user_id: string; username?: string; full_name?: string; role?: string }>(access);
      // Someone else on this browser: the last person's half-made bill and profile aren't theirs (D-17).
      if (localStorage.getItem(LAST_USER_KEY) !== String(decoded.user_id)) clearUserStorage();
      localStorage.setItem(LAST_USER_KEY, String(decoded.user_id));
      setUser({ id: decoded.user_id, username: decoded.username || decoded.full_name || username, role: (decoded.role as UserRole) || "viewer" });
      void loadProfile();

      return { success: true };
    } catch (error: any) {
      console.error("Login Error", error);
      let errorMsg = "Login failed";
      if (error.response?.data?.detail) {
        errorMsg = error.response.data.detail;
      } else if (error.response?.status === 401) {
        errorMsg = "Invalid credentials";
      }
      return { success: false, error: errorMsg };
    }
  };

  const logout = () => {
    // Ended on the server too, so a copy of the refresh token renews nothing (R4, S2). Not waited on.
    endSession(localStorage.getItem(REFRESH_KEY));
    setUser(null);
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
    // What was this person's goes with them (D-17).
    clearUserStorage();
    localStorage.removeItem(LAST_USER_KEY);
    // Let the router bounce the user visually, or redirect:
    window.location.href = "/login";
  };

  return (
    <AuthContext.Provider value={{ user, login, logout, isLoading }}>
      {!isLoading && children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
