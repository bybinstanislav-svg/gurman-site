import test from "node:test";
import assert from "node:assert/strict";
import { OrderError, priceOrderItems } from "./orderPricing.js";

const MENU = {
  products: [
    {
      id: 1,
      name: "ГУРМАН",
      price: 359,
      variants: [
        { label: "20 см", price: 325 },
        { label: "30 см", price: 595 },
      ],
      category: "pizza",
    },
    { id: 2, name: "Картофель фри", price: 65, category: "fastfood" },
  ],
  addons: [
    { id: "", name: "Без доп. ингредиентов", price: 0 },
    { id: "cheese", name: "Сыр Моцарелла — 69 ₽", price: 69 },
  ],
};

test("цена считается по меню, а не по полю price из запроса", () => {
  const items = priceOrderItems(
    [
      {
        productId: 1,
        name: "подмена названия",
        quantity: 2,
        price: 1,
        variantLabel: "30 см",
        addons: [{ id: "cheese", name: "Сыр Моцарелла — 69 ₽", price: 1 }],
      },
    ],
    MENU
  );

  assert.equal(items.length, 1);
  assert.equal(items[0].name, "ГУРМАН");
  assert.equal(items[0].price, 664);
  assert.equal(items[0].quantity, 2);
  assert.equal(items[0].variantLabel, "30 см");
  assert.deepEqual(items[0].addons, ["Сыр Моцарелла — 69 ₽"]);
});

test("позиция без вариантов берёт цену из меню", () => {
  const items = priceOrderItems(
    [{ productId: 2, quantity: "3", price: 0 }],
    MENU
  );
  assert.equal(items[0].price, 65);
  assert.equal(items[0].quantity, 3);
  assert.equal(items[0].variantLabel, null);
});

test("неизвестная позиция отклоняется", () => {
  assert.throws(
    () => priceOrderItems([{ productId: 999, quantity: 1, price: 1 }], MENU),
    (err) => err instanceof OrderError && err.status === 400
  );
});

test("позиция без productId отклоняется", () => {
  assert.throws(
    () => priceOrderItems([{ name: "что-то", quantity: 1 }], MENU),
    (err) => err instanceof OrderError
  );
});

test("неизвестный размер отклоняется", () => {
  assert.throws(
    () =>
      priceOrderItems(
        [{ productId: 1, quantity: 1, variantLabel: "40 см" }],
        MENU
      ),
    /нет варианта/
  );
});

test("размер обязателен для позиции с вариантами", () => {
  assert.throws(
    () => priceOrderItems([{ productId: 1, quantity: 1 }], MENU),
    /выберите размер/
  );
});

test("неизвестный доп. ингредиент отклоняется", () => {
  assert.throws(
    () =>
      priceOrderItems(
        [
          {
            productId: 1,
            quantity: 1,
            variantLabel: "20 см",
            addons: [{ name: "Икра — 9999 ₽" }],
          },
        ],
        MENU
      ),
    /Доп. ингредиент недоступен/
  );
});

test("пустая корзина отклоняется", () => {
  assert.throws(() => priceOrderItems([], MENU), /Корзина пуста/);
});

test('позиция без цены не принимается в заказ', () => {
  const menu = { ...MENU, products: [...MENU.products, { id: 3, name: 'Грибной стартер', price: 0, category: 'fastfood' }] };
  assert.throws(
    () => priceOrderItems([{ productId: 3, quantity: 1 }], menu),
    /Цена позиции/,
  );
});
