// Расчёт заказа на сервере: цены и состав берутся из меню, а не из запроса.
// Клиент мог подделать price — сервер его игнорирует.

export class OrderError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "OrderError";
    this.status = status;
  }
}

function findProduct(menu, productId) {
  if (!productId) return null;
  return menu.products.find((p) => Number(p.id) === productId) || null;
}

function resolveBasePrice(product, item) {
  const variants = Array.isArray(product.variants) ? product.variants : [];

  if (variants.length > 0) {
    if (!item.variantLabel) {
      throw new OrderError(`Для «${product.name}» выберите размер или порцию`);
    }
    const variant = variants.find((v) => v.label === item.variantLabel);
    if (!variant) {
      throw new OrderError(
        `Для «${product.name}» нет варианта «${item.variantLabel}»`
      );
    }
    return { price: Number(variant.price) || 0, variantLabel: variant.label };
  }

  return { price: Number(product.price) || 0, variantLabel: null };
}

function resolveAddons(menu, rawAddons) {
  const names = [];
  let price = 0;

  for (const addon of Array.isArray(rawAddons) ? rawAddons : []) {
    const name = typeof addon === "string" ? addon : addon && addon.name;
    if (!name) continue;

    // id '' — служебная строка «без доп. ингредиентов», её в заказ не пишем
    const found = menu.addons.find((a) => a.id && a.name === name);
    if (!found) {
      throw new OrderError(`Доп. ингредиент недоступен: ${name}`);
    }

    names.push(found.name);
    price += Number(found.price) || 0;
  }

  return { names, price };
}

export function priceOrderItems(rawItems, menu) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new OrderError("Корзина пуста");
  }

  return rawItems.map((item) => {
    const productId = Number(item.productId) || null;
    const product = findProduct(menu, productId);
    if (!product) {
      throw new OrderError(
        `Позиция недоступна: ${item.name || productId || "без id"}`
      );
    }

    const quantity = Math.max(1, parseInt(item.quantity, 10) || 1);
    const base = resolveBasePrice(product, item);
    const addons = resolveAddons(menu, item.addons);

    const price = Math.round(base.price + addons.price);
    if (price <= 0) {
      throw new OrderError('Цена позиции «' + product.name + '» ещё не задана');
    }

    return {
      productId: Number(product.id),
      name: product.name,
      quantity,
      price,
      variantLabel: base.variantLabel,
      addons: addons.names,
    };
  });
}
