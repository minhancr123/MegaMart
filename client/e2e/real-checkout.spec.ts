import { test, expect } from "@playwright/test";

/**
 * Real-stack browser checkout E2E.
 * Requires a running API + Next client + seeded catalogue:
 *   E2E_REAL_STACK=1
 *   E2E_API_URL=http://localhost:3101
 *   E2E_PRODUCT_ID=<product id>
 *   E2E_VARIANT_ID=<variant id>
 * Skipped by default so regular `npm run test:e2e` stays independent of a backend.
 */
const enabled = process.env.E2E_REAL_STACK === "1";
const API = process.env.E2E_API_URL || "http://localhost:3101";
const PRODUCT_ID = process.env.E2E_PRODUCT_ID || "";
const VARIANT_ID = process.env.E2E_VARIANT_ID || "";

test.describe("Real stack checkout flow", () => {
  test.skip(!enabled, "Set E2E_REAL_STACK=1 with seeded API/catalogue to run");
  test.use({ viewport: { width: 1280, height: 900 } });

  test("buyer logs in, adds to cart, selects address and places COD order", async ({
    page,
    request,
  }) => {
    const email = `ui-${Date.now()}@e2e.test`;
    const password = "Buyer12345!";
    const signup = await request.post(`${API}/api/auth/signup`, {
      data: { email, password, name: "UI Buyer" },
    });
    expect(signup.ok()).toBeTruthy();
    const signin = await request.post(`${API}/api/auth/signin`, {
      data: { email, password },
    });
    expect(signin.ok()).toBeTruthy();
    const auth = await signin.json();
    const userId: string = auth.user.id;
    const address = await request.post(`${API}/api/address`, {
      headers: { authorization: `Bearer ${auth.accessToken}` },
      data: {
        userId,
        fullName: "UI Buyer",
        phone: "0900000000",
        address: "12 Test Street",
        province: "Hà Nội",
        district: "Quận 1",
        ward: "Phường 1",
        provinceId: 1,
        districtId: 1,
        wardCode: "1",
        isDefault: true,
      },
    });
    expect(address.ok()).toBeTruthy();

    await page.goto("/auth");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Mật khẩu").fill(password);
    await page.locator("form").getByRole("button", { name: /Đăng nhập/ }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/auth"), {
      timeout: 20000,
    });

    await page.goto(`/product/${PRODUCT_ID}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({
      timeout: 20000,
    });
    // Change variant to target variant if selector exists; first variant already matches seed.
    const addBtn = page.getByRole("button", { name: /Thêm vào giỏ/ }).first();
    await expect(addBtn).toBeEnabled({ timeout: 15000 });
    await addBtn.click();
    await page.goto("/cart");
    await expect(page.getByText("UI E2E Phone").first()).toBeVisible({
      timeout: 20000,
    });
    await expect(page.getByText(/Tiếp tục thanh toán/).first()).toBeVisible({
      timeout: 20000,
    });
    await page.getByText(/Tiếp tục thanh toán/).first().click();
    await expect(page).toHaveURL(/\/checkout/);

    await expect(page.getByRole("button", { name: /^Đặt hàng$/ })).toBeEnabled({
      timeout: 20000,
    });
    await page.getByRole("button", { name: /^Đặt hàng$/ }).click();
    await page.waitForURL(/\/profile\/orders\//, { timeout: 25000 });
    await expect(page.getByText(/Chờ xử lý|PENDING/i).first()).toBeVisible({
      timeout: 15000,
    });
  });
});
