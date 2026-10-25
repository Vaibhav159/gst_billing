import axios from "axios";

// Create an Axios instance for API requests
const api = axios.create({
  baseURL: "/api/",
  headers: {
    "Content-Type": "application/json",
  },
});

// Request interceptor to attach JWT token
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem("gst_access_token");
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    // Let browser set Content-Type for FormData (multipart/form-data with boundary)
    if (config.data instanceof FormData) {
      delete config.headers["Content-Type"];
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response interceptor to handle token expiration/refresh (basic implementation)
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    // If unauthorized, you might want to try refreshing the token here.
    // For now, we'll just log out or bounce to login on 401s if it's not the login request itself.
    if (error.response?.status === 401 && !originalRequest._retry && originalRequest.url !== "token/") {
      originalRequest._retry = true;
      const refreshToken = localStorage.getItem("gst_refresh_token");
      if (refreshToken) {
        try {
          const response = await axios.post("/api/token/refresh/", { refresh: refreshToken });
          // Only for the session that asked: someone else may have signed in from another tab while it was out, or
          // this person signed out, and their tokens were stored over (review of G7, round 2).
          if (localStorage.getItem("gst_refresh_token") !== refreshToken) return Promise.reject(error);
          localStorage.setItem("gst_access_token", response.data.access);
          // Rotation is ON server-side: each refresh returns a NEW refresh
          // token and blacklists the old one. Not storing it would log the
          // user out on the second refresh of every session.
          if (response.data.refresh) {
            localStorage.setItem("gst_refresh_token", response.data.refresh);
          }
          api.defaults.headers.common["Authorization"] = `Bearer ${response.data.access}`;
          originalRequest.headers["Authorization"] = `Bearer ${response.data.access}`;
          return api(originalRequest);
        } catch (refreshError) {
          // Refresh token failed, force logout: only if they're still this session's tokens.
          if (localStorage.getItem("gst_refresh_token") === refreshToken) {
            localStorage.removeItem("gst_access_token");
            localStorage.removeItem("gst_refresh_token");
            if (window.location.pathname !== "/login") {
              window.location.href = "/login";
            }
          }
        }
      } else {
        localStorage.removeItem("gst_access_token");
        if (window.location.pathname !== "/login") {
           window.location.href = "/login";
        }
      }
    }
    return Promise.reject(error);
  }
);

export default api;
