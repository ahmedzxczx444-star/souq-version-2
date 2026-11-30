import { Car, Dealer, Reel, AuthResponse, Part } from "../types";

const API_BASE = "/api";

const getHeaders = () => {
  const token = localStorage.getItem("token");
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
};

/** A request that failed: `message` is meant for the user; `status` is 0 when the server never answered. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** Dispatched on window when the server no longer accepts this browser's session. */
export const SESSION_EXPIRED_EVENT = "session-expired";

const localized = (ar: string, en: string) => (localStorage.getItem("lang") === "en" ? en : ar);

/** fetch, with a readable error when there is no connection and a signal when the session has ended. */
export const request = async (url: string, init?: RequestInit): Promise<Response> => {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError(
      localized("تعذر الاتصال بالخادم. تحقق من اتصالك بالإنترنت وحاول مرة أخرى.", "Could not reach the server. Check your internet connection and try again."),
      0
    );
  }
  if (res.status === 401) {
    const sent = (init?.headers as Record<string, string> | undefined)?.Authorization;
    // Only the current session counts: a late answer for a replaced token changes nothing.
    if (sent && sent === `Bearer ${localStorage.getItem("token")}`) globalThis.dispatchEvent?.(new Event(SESSION_EXPIRED_EVENT));
  }
  return res;
};

/** The JSON of a successful answer; any other answer throws with the server's own message. */
export const readJson = async (res: Response): Promise<any> => {
  const body = await res.json().catch(() => null);
  if (res.ok && body !== null) return body;
  const serverMessage = res.status < 500 && typeof body?.error === "string" ? body.error : "";
  throw new ApiError(
    serverMessage || localized("حدث خطأ غير متوقع. حاول مرة أخرى بعد قليل.", "Something went wrong. Please try again shortly."),
    res.status
  );
};

export const api = {
  account: {
    // Public web deletion request: the account's email and password prove ownership.
    requestDeletion: async (email: string, password: string): Promise<{ success?: boolean; error?: string }> => {
      const res = await request(`${API_BASE}/account/delete-request`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
      try {
        return await res.json();
      } catch {
        return { error: res.status === 429 ? "Too many requests" : "Request failed" };
      }
    },
  },
  cars: {
    getAll: async (): Promise<Car[]> => {
      const res = await request(`${API_BASE}/cars`);
      return readJson(res);
    },
    getById: async (id: number): Promise<Car> => {
      const res = await request(`${API_BASE}/cars/${id}`);
      return readJson(res);
    },
    create: async (data: any): Promise<{ success: boolean; id: number }> => {
      const res = await request(`${API_BASE}/cars`, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify(data),
      });
      return readJson(res);
    },
    update: async (id: number, data: any): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/cars/${id}`, {
        method: "PUT",
        headers: getHeaders(),
        body: JSON.stringify(data),
      });
      return readJson(res);
    },
    delete: async (id: number): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/cars/${id}`, {
        method: "DELETE",
        headers: getHeaders(),
      });
      return readJson(res);
    },
    getDealerCars: async (): Promise<Car[]> => {
      const res = await request(`${API_BASE}/dealer/cars`, { headers: getHeaders() });
      return readJson(res);
    },
    promote: async (id: number): Promise<{ success: boolean; message: string; requiresPayment?: boolean }> => {
      const res = await request(`${API_BASE}/cars/${id}/promote`, {
        method: "POST",
        headers: getHeaders(),
      });
      return res.json();
    },
  },
  dealers: {
    getAll: async (type?: "top" | "luxury"): Promise<Dealer[]> => {
      const url = type ? `${API_BASE}/dealers?type=${type}` : `${API_BASE}/dealers`;
      const res = await request(url);
      return readJson(res);
    },
    getById: async (id: number): Promise<Dealer> => {
      const res = await request(`${API_BASE}/dealers/${id}`);
      return readJson(res);
    },
    getProfile: async (): Promise<Dealer> => {
      const res = await request(`${API_BASE}/dealer/profile`, { headers: getHeaders() });
      return readJson(res);
    },
    updateProfile: async (data: Partial<Dealer>): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/dealer/profile`, {
        method: "PUT",
        headers: getHeaders(),
        body: JSON.stringify(data),
      });
      return readJson(res);
    },
    rate: async (dealerId: number, rating: number): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/dealers/${dealerId}/rate`, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ rating }),
      });
      return readJson(res);
    },
    follow: async (dealerId: number): Promise<{ followed: boolean }> => {
      const res = await request(`${API_BASE}/dealers/${dealerId}/follow`, {
        method: "POST",
        headers: getHeaders(),
      });
      return readJson(res);
    },
    getFollowStatus: async (dealerId: number): Promise<{ followed: boolean }> => {
      const res = await request(`${API_BASE}/dealers/${dealerId}/follow-status`, { headers: getHeaders() });
      return readJson(res);
    },
    getStats: async (): Promise<any> => {
      const res = await request(`${API_BASE}/dealer/stats`, { headers: getHeaders() });
      return readJson(res);
    },
  },
  reels: {
    // Signed in, the answer says which reels this user already likes.
    getAll: async (): Promise<Reel[]> => {
      const res = await request(`${API_BASE}/reels`, { headers: getHeaders() });
      return readJson(res);
    },
    create: async (data: any): Promise<any> => {
      const res = await request(`${API_BASE}/reels`, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify(data),
      });
      return readJson(res);
    },
    uploadVideo: async (file: File): Promise<{ video_url: string }> => {
      const formData = new FormData();
      formData.append("video", file);
      const res = await request(`${API_BASE}/reels/upload`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${localStorage.getItem("token")}`,
        },
        body: formData,
      });
      return readJson(res);
    },
    view: async (id: number): Promise<any> => {
      const res = await request(`${API_BASE}/reels/${id}/view`, { method: "POST" });
      return readJson(res);
    },
    like: async (id: number): Promise<any> => {
      const res = await request(`${API_BASE}/reels/${id}/like`, { 
        method: "POST",
        headers: getHeaders(),
      });
      return readJson(res);
    },
  },
  search: {
    query: async (q: string): Promise<{ results: Car[]; count: number; noExactMatch: boolean; emptyQuery: boolean; parsed: any }> => {
      const res = await request(`${API_BASE}/search?q=${encodeURIComponent(q)}`);
      return readJson(res);
    },
  },
  aiSearch: {
    chat: async (
      message: string,
      history: { role: "user" | "assistant"; content: string }[],
      slots: Record<string, any>
    ): Promise<{ text: string; cars: Car[]; slots: Record<string, any>; intent: string; confidence: number; done: boolean }> => {
      const res = await request(`${API_BASE}/ai-search/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, history, slots }),
      });
      return readJson(res);
    },
  },
  smartSearch: {
    chat: async (
      message: string,
      history: { role: "user" | "assistant"; content: string }[],
      slots: Record<string, any>
    ): Promise<{ text: string; cars: Car[]; parts: Part[]; slots: Record<string, any>; domain: string; intent?: string; confidence: number; done: boolean }> => {
      const res = await request(`${API_BASE}/smart-search/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, history, slots }),
      });
      return readJson(res);
    },
  },
  favorites: {
    getAll: async (): Promise<Car[]> => {
      const res = await request(`${API_BASE}/favorites`, { headers: getHeaders() });
      return readJson(res);
    },
    toggle: async (carId: number): Promise<{ success: boolean; removed?: boolean }> => {
      const res = await request(`${API_BASE}/favorites/${carId}`, {
        method: "POST",
        headers: getHeaders(),
      });
      return readJson(res);
    },
  },
  auth: {
    login: async (credentials: any): Promise<AuthResponse> => {
      const res = await request(`${API_BASE}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(credentials),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err: any = new Error(data.error || "Invalid credentials");
        err.requiresOtpVerification = data.requiresOtpVerification;
        err.email = data.email;
        throw err;
      }
      return data;
    },
    register: async (data: any): Promise<{ success: boolean; email: string; requiresOtpVerification: boolean }> => {
      const res = await request(`${API_BASE}/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Registration failed");
      return body;
    },
    sendOtp: async (email: string, purpose: "register" | "forgot_password" | "change_email"): Promise<{ success: boolean; error?: string; cooldownSeconds?: number }> => {
      const res = await request(`${API_BASE}/auth/send-otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, purpose }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(data.error || "Failed to send verification code"), data);
      return data;
    },
    resendOtp: async (email: string, purpose: "register" | "forgot_password" | "change_email"): Promise<{ success: boolean; error?: string; cooldownSeconds?: number }> => {
      const res = await request(`${API_BASE}/auth/resend-otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, purpose }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(data.error || "Failed to resend verification code"), data);
      return data;
    },
    verifyOtp: async (email: string, otp: string, purpose: "register" | "forgot_password" | "change_email"): Promise<AuthResponse> => {
      const res = await request(`${API_BASE}/auth/verify-otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, otp, purpose }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Invalid verification code");
      return data;
    },
    forgotPassword: async (email: string): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/auth/forgot-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      return readJson(res);
    },
    resetPassword: async (data: { email: string; otp: string; password: string }): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/auth/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.error || "Failed to reset password");
      }
      return readJson(res);
    },
    changePassword: async (data: any): Promise<{ success: boolean; token?: string }> => {
      const res = await request(`${API_BASE}/auth/change-password`, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify(data),
      });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.error || "Failed to change password");
      }
      const result = await res.json();
      // The change ends every older session, this one's token included:
      // continue with the fresh token the server returned.
      if (typeof result.token === "string") localStorage.setItem("token", result.token);
      return result;
    },
    /**
     * Renews the stored session token (7-day tokens, renewed on every visit).
     * "expired" means the session was ended (expired, revoked, banned): sign out.
     */
    refreshSession: async (): Promise<"renewed" | "expired" | "offline"> => {
      try {
        const res = await request(`${API_BASE}/auth/refresh`, { method: "POST", headers: getHeaders() });
        if (res.status === 401) return "expired";
        if (!res.ok) return "offline";
        const data = await res.json();
        if (typeof data.token === "string") localStorage.setItem("token", data.token);
        return "renewed";
      } catch {
        return "offline";
      }
    },
    logoutAll: async (): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/auth/logout-all`, {
        method: "POST",
        headers: getHeaders(),
      });
      return readJson(res);
    },
    getMe: async (): Promise<any> => {
      const res = await request(`${API_BASE}/auth/me`, { headers: getHeaders() });
      return readJson(res);
    },
  },
  notifications: {
    getAll: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/notifications`, { headers: getHeaders() });
      return readJson(res);
    },
    markAsRead: async (id: number): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/notifications/${id}/read`, {
        method: "PUT",
        headers: getHeaders(),
      });
      return readJson(res);
    },
  },
  admin: {
    getStats: async (): Promise<any> => {
      const res = await request(`${API_BASE}/admin/stats`, { headers: getHeaders() });
      return readJson(res);
    },
    getCars: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/admin/cars`, { headers: getHeaders() });
      return readJson(res);
    },
    deleteCar: async (id: number): Promise<any> => {
      const res = await request(`${API_BASE}/admin/cars/${id}`, { method: "DELETE", headers: getHeaders() });
      return readJson(res);
    },
    hideCar: async (id: number): Promise<any> => {
      const res = await request(`${API_BASE}/admin/cars/${id}/hide`, { method: "PUT", headers: getHeaders() });
      return readJson(res);
    },
    unhideCar: async (id: number): Promise<any> => {
      const res = await request(`${API_BASE}/admin/cars/${id}/unhide`, { method: "PUT", headers: getHeaders() });
      return readJson(res);
    },
    getDealers: async (status?: string): Promise<any[]> => {
      const url = status ? `${API_BASE}/admin/dealers?status=${status}` : `${API_BASE}/admin/dealers`;
      const res = await request(url, { headers: getHeaders() });
      return readJson(res);
    },
    approveDealer: async (id: number): Promise<any> => {
      const res = await request(`${API_BASE}/admin/dealers/${id}/approve`, { method: "PUT", headers: getHeaders() });
      return readJson(res);
    },
    rejectDealer: async (id: number): Promise<any> => {
      const res = await request(`${API_BASE}/admin/dealers/${id}/reject`, { method: "PUT", headers: getHeaders() });
      return readJson(res);
    },
    suspendDealer: async (id: number): Promise<any> => {
      const res = await request(`${API_BASE}/admin/dealers/${id}/suspend`, { method: "PUT", headers: getHeaders() });
      return readJson(res);
    },
    deleteDealer: async (id: number): Promise<any> => {
      const res = await request(`${API_BASE}/admin/dealers/${id}`, { method: "DELETE", headers: getHeaders() });
      return readJson(res);
    },
    getUsers: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/admin/users`, { headers: getHeaders() });
      return readJson(res);
    },
    banUser: async (id: number): Promise<any> => {
      const res = await request(`${API_BASE}/admin/users/${id}/ban`, { method: "PUT", headers: getHeaders() });
      return readJson(res);
    },
    deleteUser: async (id: number): Promise<any> => {
      const res = await request(`${API_BASE}/admin/users/${id}`, { method: "DELETE", headers: getHeaders() });
      return readJson(res);
    },
    getReports: async (status?: string): Promise<any[]> => {
      const url = status ? `${API_BASE}/admin/reports?status=${status}` : `${API_BASE}/admin/reports`;
      const res = await request(url, { headers: getHeaders() });
      return readJson(res);
    },
    // action: none | hide_content | suspend_dealer | ban_user
    resolveReport: async (id: number, status: "actioned" | "dismissed", action = "none", note = ""): Promise<{ success?: boolean; error?: string }> => {
      const res = await request(`${API_BASE}/admin/reports/${id}`, { method: "PUT", headers: getHeaders(), body: JSON.stringify({ status, action, note }) });
      return readJson(res);
    },
    getActivity: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/admin/activity`, { headers: getHeaders() });
      return readJson(res);
    },
  },
  parts: {
    getDealerParts: async (): Promise<Part[]> => {
      const res = await request(`${API_BASE}/parts`, { headers: getHeaders() });
      return readJson(res);
    },
    getById: async (id: number): Promise<Part> => {
      const res = await request(`${API_BASE}/parts/${id}`);
      return readJson(res);
    },
    create: async (data: any): Promise<{ success: boolean; id: number }> => {
      const res = await request(`${API_BASE}/parts`, { method: "POST", headers: getHeaders(), body: JSON.stringify(data) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Failed to add part");
      return body;
    },
    update: async (id: number, data: any): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/parts/${id}`, { method: "PUT", headers: getHeaders(), body: JSON.stringify(data) });
      return readJson(res);
    },
    updateStatus: async (id: number, status: 'available' | 'unavailable'): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/parts/${id}/status`, { method: "PUT", headers: getHeaders(), body: JSON.stringify({ status }) });
      return readJson(res);
    },
    delete: async (id: number): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/parts/${id}`, { method: "DELETE", headers: getHeaders() });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Failed to delete part");
      return body;
    },
    getStats: async (): Promise<any> => {
      const res = await request(`${API_BASE}/parts/dealer/stats`, { headers: getHeaders() });
      return readJson(res);
    },
    search: async (q: string): Promise<{ results: Part[]; count: number; noExactMatch: boolean; emptyQuery: boolean }> => {
      const res = await request(`${API_BASE}/parts/search/query?q=${encodeURIComponent(q)}`);
      return readJson(res);
    },
    lookupPartNumber: async (partNumber: string): Promise<{ source: string; name: string; manufacturer: string; category: string; compatibleModels: any[]; confidence: number }> => {
      const res = await request(`${API_BASE}/parts/lookup/part-number`, { method: "POST", headers: getHeaders(), body: JSON.stringify({ partNumber }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Part number lookup failed");
      return body;
    },
    recognizeImage: async (image: string): Promise<{ name: string; partNumber: string; category: string; condition: string; compatibleModels: any[]; confidence: number }> => {
      const res = await request(`${API_BASE}/parts/recognize-image`, { method: "POST", headers: getHeaders(), body: JSON.stringify({ image }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Image recognition failed");
      return body;
    },
    recognizeBarcode: async (image: string): Promise<{ barcode: string; partNumber: string; manufacturer: string; category: string; confidence: number }> => {
      const res = await request(`${API_BASE}/parts/recognize-barcode`, { method: "POST", headers: getHeaders(), body: JSON.stringify({ image }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Barcode recognition failed");
      return body;
    },
    imageSearch: async (image: string): Promise<{ identification: any; results: Part[] }> => {
      const res = await request(`${API_BASE}/parts/image-search`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Image search failed");
      return body;
    },
  },
  partsOrders: {
    getDealerOrders: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/parts/orders`, { headers: getHeaders() });
      return readJson(res);
    },
    updateStatus: async (id: number, status: string): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/parts/orders/${id}/status`, { method: "PUT", headers: getHeaders(), body: JSON.stringify({ status }) });
      return readJson(res);
    },
    place: async (partId: number, data: any): Promise<{ success: boolean; id: number }> => {
      const res = await request(`${API_BASE}/parts/${partId}/order`, { method: "POST", headers: getHeaders(), body: JSON.stringify(data) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Failed to place order");
      return body;
    },
    getMyOrders: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/parts/my-orders`, { headers: getHeaders() });
      return readJson(res);
    },
  },
  dealerBranches: {
    getAll: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/dealer/branches`, { headers: getHeaders() });
      return readJson(res);
    },
    create: async (data: any): Promise<{ success: boolean; id: number }> => {
      const res = await request(`${API_BASE}/dealer/branches`, { method: "POST", headers: getHeaders(), body: JSON.stringify(data) });
      return readJson(res);
    },
    update: async (id: number, data: any): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/dealer/branches/${id}`, { method: "PUT", headers: getHeaders(), body: JSON.stringify(data) });
      return readJson(res);
    },
    delete: async (id: number): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/dealer/branches/${id}`, { method: "DELETE", headers: getHeaders() });
      return readJson(res);
    },
    getStats: async (id: number): Promise<any> => {
      const res = await request(`${API_BASE}/dealer/branches/${id}/stats`, { headers: getHeaders() });
      return readJson(res);
    },
    moveCar: async (branchId: number, carId: number): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/dealer/branches/${branchId}/move-car`, {
        method: "POST", headers: getHeaders(), body: JSON.stringify({ carId }),
      });
      return readJson(res);
    },
  },
  dealerEmployees: {
    getAll: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/dealer/employees`, { headers: getHeaders() });
      return readJson(res);
    },
    create: async (data: any): Promise<{ success: boolean; id: number }> => {
      const res = await request(`${API_BASE}/dealer/employees`, { method: "POST", headers: getHeaders(), body: JSON.stringify(data) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Failed to add employee");
      return body;
    },
    update: async (id: number, data: any): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/dealer/employees/${id}`, { method: "PUT", headers: getHeaders(), body: JSON.stringify(data) });
      return readJson(res);
    },
    delete: async (id: number): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/dealer/employees/${id}`, { method: "DELETE", headers: getHeaders() });
      return readJson(res);
    },
  },
  dealerChain: {
    getOverview: async (): Promise<any> => {
      const res = await request(`${API_BASE}/dealer/chain/overview`, { headers: getHeaders() });
      return readJson(res);
    },
  },
  importer: {
    getWarehouses: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/importer/warehouses`, { headers: getHeaders() });
      return readJson(res);
    },
    createWarehouse: async (data: any): Promise<{ success: boolean; id: number }> => {
      const res = await request(`${API_BASE}/importer/warehouses`, { method: "POST", headers: getHeaders(), body: JSON.stringify(data) });
      return readJson(res);
    },
    deleteWarehouse: async (id: number): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/importer/warehouses/${id}`, { method: "DELETE", headers: getHeaders() });
      return readJson(res);
    },
    getShipments: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/importer/shipments`, { headers: getHeaders() });
      return readJson(res);
    },
    createShipment: async (data: any): Promise<{ success: boolean; id: number }> => {
      const res = await request(`${API_BASE}/importer/shipments`, { method: "POST", headers: getHeaders(), body: JSON.stringify(data) });
      return readJson(res);
    },
    updateShipment: async (id: number, data: any): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/importer/shipments/${id}`, { method: "PUT", headers: getHeaders(), body: JSON.stringify(data) });
      return readJson(res);
    },
    addShipmentItem: async (shipmentId: number, data: any): Promise<{ success: boolean; id: number }> => {
      const res = await request(`${API_BASE}/importer/shipments/${shipmentId}/items`, { method: "POST", headers: getHeaders(), body: JSON.stringify(data) });
      return readJson(res);
    },
    getPreorders: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/importer/preorders`, { headers: getHeaders() });
      return readJson(res);
    },
    updatePreorder: async (id: number, status: string): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/importer/preorders/${id}`, { method: "PUT", headers: getHeaders(), body: JSON.stringify({ status }) });
      return readJson(res);
    },
    requestPreorder: async (dealerId: number, data: any): Promise<{ success: boolean; id: number }> => {
      const res = await request(`${API_BASE}/importer/${dealerId}/preorders`, { method: "POST", headers: getHeaders(), body: JSON.stringify(data) });
      return readJson(res);
    },
  },
  officialAgent: {
    getServiceCenters: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/official/service-centers`, { headers: getHeaders() });
      return readJson(res);
    },
    getPublicServiceCenters: async (dealerId: number): Promise<any[]> => {
      const res = await request(`${API_BASE}/official/service-centers/public/${dealerId}`);
      return readJson(res);
    },
    createServiceCenter: async (data: any): Promise<{ success: boolean; id: number }> => {
      const res = await request(`${API_BASE}/official/service-centers`, { method: "POST", headers: getHeaders(), body: JSON.stringify(data) });
      return readJson(res);
    },
    deleteServiceCenter: async (id: number): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/official/service-centers/${id}`, { method: "DELETE", headers: getHeaders() });
      return readJson(res);
    },
    getOffers: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/official/offers`, { headers: getHeaders() });
      return readJson(res);
    },
    createOffer: async (data: any): Promise<{ success: boolean; id: number }> => {
      const res = await request(`${API_BASE}/official/offers`, { method: "POST", headers: getHeaders(), body: JSON.stringify(data) });
      return readJson(res);
    },
    deleteOffer: async (id: number): Promise<{ success: boolean }> => {
      const res = await request(`${API_BASE}/official/offers/${id}`, { method: "DELETE", headers: getHeaders() });
      return readJson(res);
    },
    getWarranties: async (): Promise<any[]> => {
      const res = await request(`${API_BASE}/official/warranties`, { headers: getHeaders() });
      return readJson(res);
    },
    createWarranty: async (data: any): Promise<{ success: boolean; id: number }> => {
      const res = await request(`${API_BASE}/official/warranties`, { method: "POST", headers: getHeaders(), body: JSON.stringify(data) });
      return readJson(res);
    },
  },
  subscription: {
    getPlan: async (): Promise<any> => {
      const res = await request(`${API_BASE}/user/plan`, { headers: getHeaders() });
      return readJson(res);
    },
    getSubscription: async (userId: number): Promise<any> => {
      const res = await request(`${API_BASE}/subscription/${userId}`, { headers: getHeaders() });
      return readJson(res);
    },
    changePlan: async (userId: number, plan: string): Promise<any> => {
      const res = await request(`${API_BASE}/subscription/change-plan`, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ userId, plan }),
      });
      return readJson(res);
    },
    promote: async (userId: number, carId: number): Promise<any> => {
      const res = await request(`${API_BASE}/subscription/promote`, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ userId, carId }),
      });
      return readJson(res);
    },
  },
};
