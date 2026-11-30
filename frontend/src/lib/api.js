import axios from "axios";

export function formatApiError(body) {
  if (!body) return "Something went wrong";
  if (typeof body === "string") return body;

  const detail = body.detail ?? body.message ?? body.error;
  if (!detail) return "Something went wrong";
  if (typeof detail === "string") return detail;

  if (Array.isArray(detail)) {
    const messages = detail
      .map((item) => {
        if (!item) return "";
        if (typeof item === "string") return item;
        if (typeof item === "object") {
          const field = Array.isArray(item.loc)
            ? item.loc.filter((part) => part !== "body").join(".")
            : item.field || "";
          const msg = item.msg || item.message || JSON.stringify(item);
          return field ? `${field}: ${msg}` : msg;
        }
        return String(item);
      })
      .filter(Boolean);

    if (messages.length > 0) return messages.join("; ");
  }

  if (typeof detail === "object") {
    if (detail.msg || detail.message) return detail.msg || detail.message;
    try {
      return JSON.stringify(detail);
    } catch {
      return "Validation error";
    }
  }

  return String(detail);
}

const configuredApiUrl = import.meta.env.VITE_API_URL?.trim();
export const API_URL = configuredApiUrl
  ? configuredApiUrl.replace(/\/+$/, "").replace(/\/api$/i, "")
  : "";

export const API_CONFIGURATION_ERROR =
  "SkillSphere API is not configured. Set VITE_API_URL in the active Vite environment file and restart or rebuild the frontend.";

export const apiClient = axios.create({
  baseURL: API_URL || undefined,
  headers: { Accept: "application/json" },
});

apiClient.interceptors.request.use((config) => {
  if (!API_URL) throw new Error(API_CONFIGURATION_ERROR);

  const token =
    localStorage.getItem("skillsphere_token") ||
    sessionStorage.getItem("skillsphere_token");

  if (token) config.headers.Authorization = `Bearer ${token}`;
  if (config.data instanceof FormData) {
    delete config.headers["Content-Type"];
    delete config.headers["content-type"];
  }

  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    // Render may briefly reset a connection while waking or restarting the
    // API. Retry only idempotent reads; never replay POST/PUT/PATCH/DELETE.
    const request = error.config;
    const retryableMethod = ["get", "head", "options"].includes(
      String(request?.method || "get").toLowerCase(),
    );
    if (!error.response && request && retryableMethod) {
      const retries = Number(request.__networkRetryCount || 0);
      if (retries < 2) {
        request.__networkRetryCount = retries + 1;
        await new Promise((resolve) => setTimeout(resolve, 900 * (retries + 1)));
        return apiClient.request(request);
      }
    }

    if (!error.response) {
      if (!API_URL) error.message = API_CONFIGURATION_ERROR;
      else if (error.request) {
        error.message =
          `Cannot connect to SkillSphere API at ${API_URL}. ` +
          "Please check your connection and make sure the FastAPI backend is running.";
      }
      return Promise.reject(error);
    }

    const { status, data } = error.response;
    error.status = status;

    if (status === 401) {
      localStorage.removeItem("skillsphere_token");
      sessionStorage.removeItem("skillsphere_token");
      window.dispatchEvent(new Event("skillsphere:unauthorized"));
    }

    let body = data;
    if (typeof Blob !== "undefined" && body instanceof Blob) {
      try {
        const text = await body.text();
        body = text ? JSON.parse(text) : {};
      } catch {
        body = {};
      }
    }
    error.message = formatApiError(body);
    return Promise.reject(error);
  }
);

export async function api(path, options = {}) {
  const { body, ...requestOptions } = options;
  let data = body;

  // Existing call sites pass JSON.stringify(payload); decode it so Axios
  // applies its standard JSON request transformation and content type.
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      // Keep non-JSON request bodies as provided.
    }
  }

  const response = await apiClient.request({
    url: path,
    ...requestOptions,
    data,
  });
  return response.data;
}
