import express from "express";
import cors from "cors";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { absoluteMenuImages, getMenuData } from "./menu.js";
import { OrderError, priceOrderItems } from "./orderPricing.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ORDERS_FILE = path.join(__dirname, "orders.json");
const STOPS_FILE = path.join(__dirname, "stops.json");
const DIST_DIR = path.join(__dirname, "..", "dist");
const STAFF_TOKEN_FILE = path.join(__dirname, "staff-token.txt");

const app = express();
const PORT = process.env.PORT || 3000;

// Публичный адрес, по которому сервер раздаёт файлы сайта (фото блюд).
const IMAGES_BASE = (process.env.GURMAN_IMAGES_BASE || "https://api.гурман-супермаркет.рф").replace(/\/+$/, "");

app.use(cors());
app.use(express.json());

// --- Запись JSON: очередь, чтобы быстрые сохранения не затирали друг друга ---
const writeQueues = new Map();

function writeJsonQueued(file, data) {
  const snapshot = JSON.stringify(data, null, 2);
  const previous = writeQueues.get(file) || Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(() => fs.promises.writeFile(file, snapshot))
    .catch((err) =>
      console.error(`Ошибка сохранения ${path.basename(file)}:`, err.message)
    );
  writeQueues.set(file, next);
  return next;
}

// --- Доступ сотрудников: экран кухни и управление стоп-листом ---
// Код задаётся переменной окружения GURMAN_STAFF_TOKEN. Если её нет, код
// читается из server/staff-token.txt (или создаётся там при первом запуске).
// Публичные эндпоинты (меню, оформление заказа, версия, стоп-лист для витрины)
// от кода не зависят.
function resolveStaffToken() {
  const fromEnv = (process.env.GURMAN_STAFF_TOKEN || "").trim();
  if (fromEnv) return fromEnv;

  try {
    const fromFile = fs.readFileSync(STAFF_TOKEN_FILE, "utf8").trim();
    if (fromFile) return fromFile;
  } catch {
    /* файла ещё нет */
  }

  const token = crypto.randomBytes(9).toString("base64url");
  fs.writeFileSync(STAFF_TOKEN_FILE, token + "\n", { mode: 0o600 });
  console.log(`🔑 Код доступа сотрудников создан: ${STAFF_TOKEN_FILE}`);
  return token;
}

const STAFF_TOKEN = resolveStaffToken();

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function requireStaff(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (token && safeEqual(token, STAFF_TOKEN)) return next();
  res.status(401).json({ error: "Нужен код доступа сотрудника" });
}

// --- Хранение заказов: в файле, чтобы не терялись при перезапуске сервера ---
let orders = [];
let nextId = 1;

try {
  if (fs.existsSync(ORDERS_FILE)) {
    orders = JSON.parse(fs.readFileSync(ORDERS_FILE, "utf8"));
    nextId = orders.reduce((max, o) => Math.max(max, o.id), 0) + 1;
  }
} catch (err) {
  console.error(
    "Не удалось прочитать orders.json, стартую с пустым списком:",
    err.message
  );
  orders = [];
}

const saveOrders = () => writeJsonQueued(ORDERS_FILE, orders);

// --- Стоп-лист: позиции, которых нет в наличии [{ id, name }] ---
let stops = [];

try {
  if (fs.existsSync(STOPS_FILE)) {
    stops = JSON.parse(fs.readFileSync(STOPS_FILE, "utf8"));
  }
} catch (err) {
  console.error("Не удалось прочитать stops.json:", err.message);
  stops = [];
}

const saveStops = () => writeJsonQueued(STOPS_FILE, stops);

// Допустимые статусы заказа и какое поле-время заполняется при переходе
const STATUSES = {
  new: null,
  cooking: "startedAt",
  ready: "readyAt",
  completed: "completedAt",
};

// 1. Создание нового заказа (сюда отправляет данные сайт)
app.post("/api/orders", async (req, res) => {
  const { customerName, phone, comment, orderType, address } = req.body;
  const rawItems = req.body.items;

  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return res.status(400).json({ error: "Корзина пуста" });
  }

  await refreshAutoClosed();

  // заказы с позициями из стоп-листа не принимаем
  const stoppedIds = new Set((await effectiveStops()).map((s) => Number(s.id)));
  const stoppedInOrder = rawItems.filter((item) =>
    stoppedIds.has(Number(item.productId))
  );
  if (stoppedInOrder.length > 0) {
    const menuProducts = getMenuData().products;
    const names = [
      ...new Set(
        stoppedInOrder.map((item) => {
          const product = menuProducts.find(
            (p) => Number(p.id) === Number(item.productId)
          );
          return product ? product.name : item.name || "позиция";
        })
      ),
    ].join(", ");
    return res
      .status(409)
      .json({
        error: `Эти позиции сейчас недоступны: ${names}. Уберите их из корзины.`,
      });
  }

  // Цены и состав считаем по актуальному меню — присланные клиентом цены игнорируем
  let normalizedItems;
  try {
    normalizedItems = priceOrderItems(rawItems, getMenuData());
  } catch (err) {
    if (err instanceof OrderError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error("Ошибка расчёта заказа:", err);
    return res.status(500).json({ error: "Не удалось рассчитать заказ" });
  }

  const itemsTotal = normalizedItems.reduce(
    (sum, i) => sum + i.price * i.quantity,
    0
  );
  // Доставка: 200 ₽ при заказе меньше 3000 ₽, от 3000 ₽ — бесплатно
  const type = orderType === "delivery" ? "delivery" : "pickup";
  const deliveryFee = type === "delivery" && itemsTotal < 3000 ? 200 : 0;
  const total = itemsTotal + deliveryFee;
  const now = new Date().toISOString();

  const newOrder = {
    id: nextId++,
    customerName: (customerName || "").trim() || "Гость",
    phone: (phone || "").trim(),
    orderType: type,
    address: type === "delivery" ? (address || "").trim() : "",
    comment: (comment || "").trim(),
    items: normalizedItems,
    itemsTotal,
    deliveryFee,
    total,
    status: "new",
    createdAt: now,
    startedAt: null,
    readyAt: null,
    completedAt: null,
  };

  orders.push(newOrder);
  saveOrders();
  console.log(
    `📥 Новый заказ #${newOrder.id} (${
      newOrder.orderType === "delivery" ? "доставка" : "самовывоз"
    }) на ${total} ₽`
  );
  res.status(201).json({ success: true, order: newOrder });
});

// 2. Активные заказы (отсюда экран кухни забирает данные)
app.get("/api/orders/active", requireStaff, (req, res) => {
  const activeOrders = orders
    .filter((o) => o.status !== "completed")
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  res.json(activeOrders);
});

// 2b. История: выполненные заказы за последние 3 дня.
// Более старые записи удаляются (история «сбрасывается»).
const HISTORY_DAYS = 3;

function pruneOrders() {
  const cutoff = Date.now() - HISTORY_DAYS * 24 * 3600 * 1000;
  const before = orders.length;
  orders = orders.filter(
    (o) => new Date(o.completedAt || o.createdAt).getTime() >= cutoff
  );
  if (orders.length !== before) {
    console.log(
      `История: удалено ${
        before - orders.length
      } заказов старше ${HISTORY_DAYS} дней`
    );
    saveOrders();
  }
}

app.get("/api/orders/history", requireStaff, (req, res) => {
  pruneOrders();
  const history = orders
    .filter((o) => o.status === "completed")
    .sort(
      (a, b) =>
        new Date(b.completedAt || b.createdAt) -
        new Date(a.completedAt || a.createdAt)
    );
  res.json(history);
});

// 3. Изменение статуса заказа (кнопки на экране кухни)
app.patch("/api/orders/:id", requireStaff, (req, res) => {
  const orderId = parseInt(req.params.id);
  const { status } = req.body;

  if (!STATUSES.hasOwnProperty(status)) {
    return res.status(400).json({ error: "Недопустимый статус" });
  }

  const order = orders.find((o) => o.id === orderId);
  if (!order) {
    return res.status(404).json({ error: "Заказ не найден" });
  }

  order.status = status;
  // при возврате назад — очищаем все отметки времени после текущего статуса
  order.startedAt = ["cooking", "ready", "completed"].includes(status)
    ? order.startedAt || new Date().toISOString()
    : null;
  order.readyAt = ["ready", "completed"].includes(status)
    ? order.readyAt || new Date().toISOString()
    : null;
  order.completedAt = status === "completed" ? new Date().toISOString() : null;

  saveOrders();
  console.log(`🔄 Заказ #${orderId}: статус → ${status}`);
  res.json({ success: true, order });
});

// 4. Меню для сайта и приложения (подгружается с сервера, чтобы менять цены
// без пересборки приложения). Файл перечитывается при изменении на диске —
// после `git pull` на сервере изменения видны сразу, без перезапуска.
app.get("/api/menu", (req, res) => {
  try {
    res.json(absoluteMenuImages(getMenuData(), IMAGES_BASE));
  } catch (err) {
    console.error("Ошибка чтения меню:", err.message);
    res.status(500).json({ error: "Не удалось загрузить меню" });
  }
});

// 4b. Версия приложения для принудительного обновления.
// Файл server/app-version.json: minVersionCode — минимальная версия,
// ниже которой приложение требует обновления; updateUrl — ссылка на RuStore.
app.get("/api/app-version", (req, res) => {
  try {
    res.json(
      JSON.parse(
        fs.readFileSync(path.join(__dirname, "app-version.json"), "utf8")
      )
    );
  } catch (err) {
    res.json({ minVersionCode: 0, force: false, updateUrl: "", note: "" });
  }
});

// 5. Стоп-лист — позиции, которых нет в наличии.
// Два слоя: ручные стопы (stops.json, ставит повар) + автостоп по времени МСК
// (всё на стопе после 19:00, снимается в 10:00). Итоговый список — их объединение.
let autoClosed = false;

const mskHour = () => (new Date().getUTCHours() + 3) % 24;
const computeAutoClosed = () => {
  if (process.env.GURMAN_FORCE_AUTOSTOP === "on") return true;
  if (process.env.GURMAN_FORCE_AUTOSTOP === "off") return false;
  const h = mskHour();
  return h >= 19 || h < 10;
};

const effectiveStops = async () => {
  if (!autoClosed) return stops;
  const { products } = getMenuData();
  return products.map((p) => ({ id: p.id, name: p.name }));
};

const refreshAutoClosed = async () => {
  const want = computeAutoClosed();
  if (want !== autoClosed) {
    autoClosed = want;
    console.log(
      `🌙 Автостоп ${
        autoClosed
          ? "ВКЛЮЧЁН (закрыто до 10:00 МСК)"
          : "выключен (принимаем заказы)"
      }`
    );
  }
};

app.get("/api/stops", async (req, res) => {
  await refreshAutoClosed();
  res.json({
    autoClosed,
    resumesAt: "10:00",
    stops: await effectiveStops(),
    manual: stops,
  });
});

// массовая установка: { stopped: true/false, category: 'pizza'|'fastfood'|'mangal'|'all' }
app.post("/api/stops/bulk", requireStaff, async (req, res) => {
  const { stopped, category } = req.body;
  if (typeof stopped !== "boolean") {
    return res.status(400).json({ error: "Нужен stopped (true/false)" });
  }
  const { products } = getMenuData();
  const targets =
    category && category !== "all"
      ? products.filter((p) => p.category === category)
      : products;

  if (stopped) {
    for (const p of targets) {
      if (!stops.find((s) => Number(s.id) === Number(p.id))) {
        stops.push({ id: p.id, name: p.name });
      }
    }
  } else {
    const ids = new Set(targets.map((p) => Number(p.id)));
    stops = stops.filter((s) => !ids.has(Number(s.id)));
  }

  saveStops();
  console.log(
    `🚫 Массовый стоп (${category || "all"}): ${
      stopped ? "на стоп" : "в продажу"
    } — ${targets.length} позиций`
  );
  res.json({
    success: true,
    autoClosed,
    stops: await effectiveStops(),
    manual: stops,
  });
});

app.put("/api/stops/:id", requireStaff, async (req, res) => {
  const productId = parseInt(req.params.id);
  const { stopped, name } = req.body;

  if (!Number.isInteger(productId) || typeof stopped !== "boolean") {
    return res
      .status(400)
      .json({ error: "Нужны id позиции и stopped (true/false)" });
  }

  const existing = stops.find((s) => Number(s.id) === productId);
  if (stopped && !existing) {
    stops.push({
      id: productId,
      name: String(name || "").trim() || `Позиция #${productId}`,
    });
  } else if (!stopped && existing) {
    stops = stops.filter((s) => Number(s.id) !== productId);
  }

  saveStops();
  console.log(
    `🚫 Стоп-лист: "${existing?.name || name || productId}" ${
      stopped ? "остановлена" : "в продаже"
    }`
  );
  res.json({
    success: true,
    autoClosed,
    stops: await effectiveStops(),
    manual: stops,
  });
});

// Раздача собранного сайта (dist), если он есть — тогда экран кухни и сайт
// живут на одном сервере и обращаются к API без CORS
if (fs.existsSync(DIST_DIR)) {
  app.use(
    express.static(DIST_DIR, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith(".html"))
          res.setHeader("Cache-Control", "no-cache");
        else if (/.(js|css)$/.test(filePath))
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      },
    })
  );
  app.use((req, res, next) => {
    if (req.method === "GET" && !req.path.startsWith("/api/")) {
      res.setHeader("Cache-Control", "no-cache");
      return res.sendFile(path.join(DIST_DIR, "index.html"));
    }
    next();
  });
}

app.listen(PORT, () => {
  console.log(`🚀 Сервер «Гурман» запущен на порту ${PORT}`);
  refreshAutoClosed();
  setInterval(refreshAutoClosed, 30000);
  setInterval(pruneOrders, 3600000);
});
