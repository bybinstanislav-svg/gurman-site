import test from "node:test";
import assert from "node:assert/strict";
import { readMenuFile } from "./menu.js";

test("menuData.js читается без ESM-импорта и отдаёт все три набора данных", () => {
  const menu = readMenuFile();

  assert.ok(Array.isArray(menu.products), "products должен быть массивом");
  assert.ok(menu.products.length > 0, "в меню должны быть позиции");
  assert.ok(Array.isArray(menu.addons), "addons должен быть массивом");
  assert.ok(menu.tv && typeof menu.tv === "object", "tv должен быть объектом");
});

test("у каждой позиции меню есть id, имя и категория", () => {
  const menu = readMenuFile();

  for (const product of menu.products) {
    assert.ok(
      Number.isInteger(product.id),
      `id позиции «${product.name}» должен быть числом`
    );
    assert.ok(product.name, `у позиции ${product.id} должно быть имя`);
    assert.ok(
      product.category,
      `у позиции «${product.name}» должна быть категория`
    );
  }
});

import { absoluteMenuImages } from './menu.js';

test('картинки меню отдаются абсолютными ссылками', () => {
  const menu = absoluteMenuImages(readMenuFile(), 'https://api.example');
  const popcorn = menu.products.find((p) => p.name === 'Куриный попкорн');
  assert.equal(popcorn.image, 'https://api.example/chicken-popcorn.webp');

  const external = absoluteMenuImages(
    { products: [{ name: 'X', image: 'https://cdn.example/x.png' }], addons: [], tv: {} },
    'https://api.example',
  );
  assert.equal(external.products[0].image, 'https://cdn.example/x.png');
});
