import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MENU_FILE = path.join(__dirname, "..", "src", "menuData.js");

// menuData.js — файл с данными (без импортов), последняя строка — экспорт объектов.
// Читаем и вычисляем его напрямую, а не через import(): Node кэширует ESM-модули
// по URL навсегда, поэтому import() с ?t=Date.now() копил по копии модуля на каждый
// запрос (утечка памяти). Так файл можно перечитывать после `git pull` сколько угодно.
const EXPORT_RE =
  /export\s*\{\s*PIZZA_ADDONS\s*,\s*MENU_DATA\s*,\s*TV_DATA\s*\};?\s*$/;

export function readMenuFile(file = DEFAULT_MENU_FILE) {
  const source = fs.readFileSync(file, "utf8");
  if (!EXPORT_RE.test(source)) {
    throw new Error(
      "menuData.js должен экспортировать PIZZA_ADDONS, MENU_DATA, TV_DATA"
    );
  }

  const body = source.replace(
    EXPORT_RE,
    "\nreturn { PIZZA_ADDONS, MENU_DATA, TV_DATA };"
  );
  // Файл меню — доверенный исходник из репозитория, как и раньше при import().
  const data = new Function(body)();

  if (!Array.isArray(data.MENU_DATA)) {
    throw new Error("menuData.js: MENU_DATA должен быть массивом");
  }

  return {
    products: data.MENU_DATA,
    addons: Array.isArray(data.PIZZA_ADDONS) ? data.PIZZA_ADDONS : [],
    tv: data.TV_DATA || {},
  };
}

let cache = null;

// Кэш по времени изменения файла: цены меняются после `git pull` без перезапуска,
// а лишних вычислений на каждый запрос нет.
export function getMenuData(file = DEFAULT_MENU_FILE) {
  const mtimeMs = fs.statSync(file).mtimeMs;
  if (!cache || cache.file !== file || cache.mtimeMs !== mtimeMs) {
    cache = { file, mtimeMs, data: readMenuFile(file) };
  }
  return cache.data;
}

// В приложении фото блюд ищутся внутри APK, поэтому относительные имена файлов
// превращаем в абсолютные ссылки: так установленное приложение показывает
// фотографии новых позиций без пересборки, а на сайте работают те же адреса.
export function absoluteMenuImages(menu, baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (!base) return menu;

  const fix = (image) => {
    if (typeof image !== 'string' || !image) return image;
    if (/^https?:\/\//i.test(image)) return image;
    return base + '/' + image.replace(/^\.?\//, '');
  };

  return {
    ...menu,
    products: menu.products.map((product) => (
      product && product.image ? { ...product, image: fix(product.image) } : product
    )),
  };
}
