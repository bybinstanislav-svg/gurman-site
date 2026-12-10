// ── АДРЕС СЕРВЕРА ЗАКАЗОВ ──
// Виртуальная машина Яндекс Клауд. По этому адресу заказы уходят
// и с сайта (гурман-супермаркет.рф), и из Android-приложения.
const APP_SERVER_URL = "https://api.гурман-супермаркет.рф";
const STAFF_TOKEN_KEY = "gurman_staff_token";

function readLocalStorage(key) {
  try {
    return (
      (typeof window !== "undefined" && window.localStorage.getItem(key)) || ""
    );
  } catch {
    return "";
  }
}

function writeLocalStorage(key, value) {
  try {
    if (typeof window === "undefined") return;
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch {
    /* приватный режим или запрет хранилища */
  }
}

// Приоритет адреса:
// 1. Ручной override через localStorage ('gurman_api') — для тестов на локальной сети
// 2. В разработке — localhost:3000 (не ходим в прод с локальной машины)
// 3. На сайте и в приложении (прод) — APP_SERVER_URL
const API_BASE =
  readLocalStorage("gurman_api").replace(/\/+$/, "") ||
  (import.meta.env.DEV ? "http://localhost:3000" : APP_SERVER_URL);

// Код доступа сотрудника (экран кухни и стоп-лист): сервер требует его для
// служебных запросов. Вводится один раз и хранится в localStorage.
export const staffAuth = {
  getToken: () => readLocalStorage(STAFF_TOKEN_KEY),
  setToken: (token) =>
    writeLocalStorage(STAFF_TOKEN_KEY, String(token || "").trim()),
  clearToken: () => writeLocalStorage(STAFF_TOKEN_KEY, ""),
};

async function request(path, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {}),
  };
  const staffToken = staffAuth.getToken();
  if (staffToken) headers.Authorization = `Bearer ${staffToken}`;

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });
  if (!response.ok) {
    let message = `Ошибка сервера (${response.status})`;
    try {
      const data = await response.json();
      if (data.error) message = data.error;
    } catch {
      /* ответ без JSON */
    }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

export const api = {
  // Меню (грузится с сервера — цены обновляются без пересборки приложения)
  fetchMenu: () => request("/api/menu"),

  // Минимально допустимая версия приложения (для принудительного обновления)
  fetchAppVersion: () => request("/api/app-version"),

  // Оформление заказа с сайта / из приложения
  createOrder: (order) =>
    request("/api/orders", { method: "POST", body: JSON.stringify(order) }),

  // Активные заказы для экрана кухни
  fetchActiveOrders: () => request("/api/orders/active"),

  // История выполненных заказов (за 3 дня)
  fetchHistory: () => request("/api/orders/history"),

  // Смена статуса: new | cooking | ready | completed
  updateOrderStatus: (orderId, status) =>
    request(`/api/orders/${orderId}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),

  // Стоп-лист: { autoClosed, stops (итоговый), manual (ручные) }
  fetchStops: () => request("/api/stops"),

  // Массовый стоп: category — 'pizza'|'fastfood'|'mangal' или 'all'
  stopBulk: (category, stopped) =>
    request("/api/stops/bulk", {
      method: "POST",
      body: JSON.stringify({ category, stopped }),
    }),

  // Поставить/снять позицию со стопа
  setStopped: (productId, stopped, name) =>
    request(`/api/stops/${productId}`, {
      method: "PUT",
      body: JSON.stringify({ stopped, name }),
    }),
};
