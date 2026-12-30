import { test, expect } from "@playwright/test";

/**
 * Browser E2E cho các trang vận hành mới trên stack thật.
 * Bật bằng E2E_REAL_STACK=1 kèm API/client đang chạy:
 *   E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD (mặc định admin@demo.test / Demo12345!)
 *   E2E_SUPPLIER_ID (tùy chọn) để test trang công nợ NCC
 */
const enabled = process.env.E2E_REAL_STACK === "1";
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || "admin@demo.test";
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || "Demo12345!";
const SUPPLIER_ID = process.env.E2E_SUPPLIER_ID || "";

test.describe("Admin operations pages", () => {
  test.skip(!enabled, "Set E2E_REAL_STACK=1 with seeded stack to run");
  test.use({ viewport: { width: 1280, height: 900 } });

  test("admin quản lý shipper, kênh hoàn tiền, đối soát COD gộp và báo giá vận chuyển", async ({
    page,
  }) => {
    await page.goto("/auth");
    await page.getByLabel("Email").fill(ADMIN_EMAIL);
    await page.getByLabel("Mật khẩu").fill(ADMIN_PASSWORD);
    await page.locator("form").getByRole("button", { name: /Đăng nhập/ }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/auth"), {
      timeout: 20000,
    });

    await page.goto("/admin/shippers");
    await expect(
      page.getByRole("heading", { name: "Shipper giao hàng" }),
    ).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole("button", { name: /Thêm shipper/ }).first()).toBeVisible();

    await page.goto("/admin/refund-channels");
    await expect(
      page.getByRole("heading", { name: "Cấu hình kênh hoàn tiền" }),
    ).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(/Ví MegaMart/).first()).toBeVisible();
    await expect(page.getByText(/SePay/).first()).toBeVisible();

    await page.goto("/admin/reconciliation");
    await expect(
      page.getByRole("heading", { name: /Đối soát COD gộp/ }),
    ).toBeVisible({ timeout: 20000 });
    await expect(
      page.getByPlaceholder(/Mã chứng từ carrier/),
    ).toBeVisible();

    await page.goto("/admin/shipping-quotes");
    await expect(
      page.getByRole("heading", { name: /Báo giá vận chuyển thủ công/ }),
    ).toBeVisible({ timeout: 20000 });

    if (SUPPLIER_ID) {
      await page.goto(`/admin/inventory/suppliers/${SUPPLIER_ID}/payables`);
      await expect(page.getByText(/Công nợ nhà cung cấp/).first()).toBeVisible({
        timeout: 20000,
      });
      await expect(page.getByRole("button", { name: /Xuất CSV/ })).toBeVisible();
      await expect(page.getByText(/Sổ công nợ/)).toBeVisible();
    }
  });
});
