"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ComponentType } from "react";
import {
  Activity,
  Bell,
  Bot,
  CalendarDays,
  FileText,
  FolderTree,
  Gift,
  History,
  Image as ImageIcon,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  Package,
  Receipt,
  RotateCcw,
  Ruler,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Tag,
  Truck,
  CreditCard,
  Undo2,
  Users,
  Wallet,
  Warehouse,
  Zap,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { useAuthStore } from "@/store/authStore";
import { fetchAdminNotifications } from "@/lib/adminOpsApi";

type NavItem = {
  title: string;
  href: string;
  icon: ComponentType<{ className?: string }>;
};

const mainItems: NavItem[] = [
  { title: "Tổng quan", href: "/admin", icon: LayoutDashboard },
  { title: "Sản phẩm", href: "/admin/products", icon: Package },
  { title: "Danh mục", href: "/admin/categories", icon: FolderTree },
  { title: "Đơn hàng", href: "/admin/orders", icon: ShoppingCart },
  { title: "Yêu cầu đổi hàng", href: "/admin/exchanges", icon: RotateCcw },
  { title: "Hàng chờ hoàn tiền", href: "/admin/refunds", icon: Undo2 },
  { title: "Hóa đơn điện tử", href: "/admin/einvoices", icon: Receipt },
  { title: "Shipper giao hàng", href: "/admin/shippers", icon: Truck },
  {
    title: "Đối soát giao dịch",
    href: "/admin/reconciliation",
    icon: ShieldCheck,
  },
  {
    title: "Báo giá vận chuyển",
    href: "/admin/shipping-quotes",
    icon: Truck,
  },
  {
    title: "Kích thước vận chuyển",
    href: "/admin/products/shipping",
    icon: Ruler,
  },
  {
    title: "Kênh hoàn tiền",
    href: "/admin/refund-channels",
    icon: CreditCard,
  },
  { title: "Bảo hành serial", href: "/admin/warranty", icon: ShieldCheck },
  { title: "Người dùng", href: "/admin/users", icon: Users },
  { title: "Khách hàng & phân khúc", href: "/admin/crm", icon: Activity },
  { title: "Chiến dịch giữ chân", href: "/admin/campaigns", icon: Megaphone },
  { title: "Kho hàng", href: "/admin/inventory", icon: Warehouse },
  { title: "Công nợ NCC", href: "/admin/inventory/payables", icon: Wallet },
  { title: "Khuyến mãi", href: "/admin/sales", icon: Tag },
  {
    title: "Chiến dịch bán hàng",
    href: "/admin/commercial-campaigns",
    icon: CalendarDays,
  },
  { title: "Flash Sales", href: "/admin/flash-sales", icon: Zap },
  { title: "Loyalty AI", href: "/admin/loyalty-nurture", icon: Gift },
  { title: "Voucher AI", href: "/admin/voucher-governance", icon: ShieldCheck },
  { title: "Agent Jobs", href: "/admin/agent-jobs", icon: Bot },
  { title: "Banner", href: "/admin/banners", icon: ImageIcon },
  { title: "Bài viết", href: "/admin/posts", icon: FileText },
  { title: "Phân tích", href: "/admin/analytics", icon: Activity },
  { title: "Nhật ký hệ thống", href: "/admin/audit-logs", icon: History },
];

const settingsItem: NavItem = {
  title: "Cài đặt",
  href: "/admin/settings",
  icon: Settings,
};

function AdminLogo({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Link
      href="/admin"
      onClick={onNavigate}
      className="flex items-center gap-3 px-1"
    >
      <span className="grid h-10 w-10 place-items-center rounded-lg bg-[#ff4d00] text-lg font-black text-white">
        M
      </span>
      <span className="min-w-0">
        <span className="block text-base font-extrabold tracking-tight text-white">
          MegaMart VN
        </span>
        <span className="block text-[11px] text-zinc-500">
          Hệ thống Quản trị
        </span>
      </span>
    </Link>
  );
}

function Navigation({
  pathname,
  onNavigate,
  closeOnNavigate,
}: {
  pathname: string;
  onNavigate?: () => void;
  closeOnNavigate?: boolean;
}) {
  const allNavHrefs = [...mainItems, settingsItem].map((i) => i.href);
  const isActive = (item: NavItem) => {
    if (item.href === "/admin") return pathname === item.href;
    const matches =
      pathname === item.href || pathname.startsWith(`${item.href}/`);
    if (!matches) return false;
    const hasMoreSpecific = allNavHrefs.some(
      (h) =>
        h !== item.href &&
        h.length > item.href.length &&
        h.startsWith(`${item.href}/`) &&
        (pathname === h || pathname.startsWith(`${h}/`)),
    );
    return !hasMoreSpecific;
  };
  const renderLink = (item: NavItem) => {
    const active = isActive(item);
    const link = (
      <Link
        key={item.href}
        href={item.href}
        onClick={onNavigate}
        className={`relative flex min-h-10 items-center gap-3 rounded-md px-3 py-2 text-[13px] font-medium transition-colors duration-200 ${
          active
            ? "bg-white/[0.08] text-white before:absolute before:inset-y-1 before:left-0 before:w-1 before:rounded-r before:bg-[#ff4d00]"
            : "text-zinc-400 hover:bg-white/[0.05] hover:text-white"
        }`}
      >
        <item.icon
          className={`h-[18px] w-[18px] ${active ? "text-[#ff6b00]" : "text-zinc-500"}`}
        />
        <span>{item.title}</span>
      </Link>
    );

    if (closeOnNavigate) {
      return (
        <SheetClose asChild key={item.href}>
          {link}
        </SheetClose>
      );
    }

    return link;
  };

  return (
    <>
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
        {mainItems.map(renderLink)}
      </nav>
      <div className="border-t border-white/10 p-3">
        {renderLink(settingsItem)}
      </div>
    </>
  );
}

function AdminNotificationBell({ dark = false }: { dark?: boolean }) {
  const [total, setTotal] = useState(0);
  const [items, setItems] = useState<
    Array<{
      id: string;
      type: string;
      severity: string;
      title: string;
      message: string;
      count: number;
      link: string;
    }>
  >([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    try {
      setLoading(true);
      const data = await fetchAdminNotifications();
      setTotal(data.total || 0);
      setItems(data.items || []);
    } catch {
      // Không chặn UI nếu API thông báo lỗi tạm thời
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="relative">
      <button
        type="button"
        aria-label={`Thông báo quản trị (${total})`}
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void load();
        }}
        className={`relative grid h-9 w-9 place-items-center rounded-lg transition-colors ${
          dark
            ? "bg-white/[0.06] text-zinc-300 hover:bg-white/[0.12] hover:text-white"
            : "border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
        }`}
      >
        <Bell className="h-4 w-4" />
        {total > 0 && (
          <span className="absolute -right-1 -top-1 min-w-[18px] rounded-full bg-[#ff4d00] px-1 text-center text-[10px] font-bold leading-[18px] text-white">
            {total > 99 ? "99+" : total}
          </span>
        )}
      </button>
      {open && (
        <>
          <button
            type="button"
            aria-label="Đóng thông báo"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div className="absolute right-0 z-50 mt-2 w-80 max-w-[90vw] rounded-xl border border-zinc-200 bg-white p-2 text-zinc-900 shadow-xl">
            <div className="flex items-center justify-between px-2 py-1.5">
              <p className="text-sm font-bold">Trung tâm thông báo</p>
              <button
                type="button"
                className="text-xs font-medium text-primary hover:underline"
                onClick={() => void load()}
                disabled={loading}
              >
                {loading ? "Đang tải..." : "Làm mới"}
              </button>
            </div>
            <div className="max-h-96 overflow-y-auto">
              {!items.length && (
                <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                  Không có việc cần xử lý.
                </p>
              )}
              {items.map((it) => (
                <Link
                  key={it.id}
                  href={it.link}
                  onClick={() => setOpen(false)}
                  className="flex items-start gap-2 rounded-lg px-2 py-2 hover:bg-zinc-50"
                >
                  <span
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                      it.severity === "DANGER"
                        ? "bg-red-500"
                        : it.severity === "WARNING"
                          ? "bg-amber-500"
                          : "bg-sky-500"
                    }`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold">{it.title}</span>
                      <span className="rounded-full bg-zinc-100 px-1.5 text-[10px] font-bold text-zinc-600">
                        {it.count}
                      </span>
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-zinc-500">
                      {it.message}
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, hasHydrated, logout } = useAuthStore();
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const overlaySelector =
      '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]';
    const releaseStuckPointerLock = () => {
      // Bỏ qua rất sớm khi body không bị khóa để observer toàn cây không tốn query DOM.
      if (document.body.style.pointerEvents !== "none") return;
      // Giữ khóa khi overlay vẫn còn trong DOM, kể cả lúc animation đóng.
      if (!document.querySelector(overlaySelector)) {
        document.body.style.pointerEvents = "";
      }
    };

    releaseStuckPointerLock();
    const observer = new MutationObserver(releaseStuckPointerLock);
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["style", "class"],
      childList: true,
      subtree: true,
    });
    window.addEventListener("focus", releaseStuckPointerLock);

    return () => {
      observer.disconnect();
      window.removeEventListener("focus", releaseStuckPointerLock);
      releaseStuckPointerLock();
    };
  }, [pathname]);

  useEffect(() => {
    if (!hasHydrated) return;
    if (!user) router.replace("/auth");
    else if (user.role !== "ADMIN") router.replace("/");
  }, [hasHydrated, router, user]);

  if (!hasHydrated || !user || user.role !== "ADMIN") {
    return (
      <div className="grid min-h-screen place-items-center bg-[#f7f8fa]">
        <div className="text-center">
          <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-2 border-zinc-200 border-t-[#ff4d00]" />
          <p className="text-sm text-zinc-500">
            Đang kiểm tra quyền truy cập...
          </p>
        </div>
      </div>
    );
  }

  const handleLogout = () => {
    logout();
    router.push("/");
  };

  return (
    <div data-admin-shell className="min-h-screen bg-[#f7f8fa]">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[260px] flex-col bg-[#0d0e11] lg:flex">
        <div className="border-b border-white/10 p-5">
          <div className="flex items-center justify-between gap-2">
            <AdminLogo />
            <AdminNotificationBell dark />
          </div>
        </div>
        <Navigation pathname={pathname} />
        <div className="border-t border-white/10 p-4">
          <div className="mb-3 flex items-center gap-3 rounded-lg bg-white/[0.04] p-3">
            <span className="grid h-9 w-9 place-items-center rounded-full bg-[#ff4d00]/15 text-sm font-bold text-[#ff8a52]">
              {user.name?.charAt(0)?.toUpperCase() || "A"}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-white">
                {user.name || "Quản trị viên"}
              </p>
              <p className="truncate text-[11px] text-zinc-500">
                Administrator
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            onClick={handleLogout}
            className="w-full justify-start text-zinc-400 hover:bg-red-500/10 hover:text-red-300"
          >
            <LogOut className="h-4 w-4" /> Đăng xuất
          </Button>
        </div>
      </aside>

      <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-zinc-200 bg-white px-4 lg:hidden">
        <span className="flex items-center gap-2 text-sm font-extrabold text-zinc-900">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#ff4d00] text-white">
            M
          </span>
          MegaMart VN
        </span>
        <div className="flex items-center gap-2">
          <AdminNotificationBell />
          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetTrigger asChild>
              <Button variant="outline" size="icon" aria-label="Mở menu quản trị">
                <Menu className="h-5 w-5" />
              </Button>
            </SheetTrigger>
          <SheetContent
            side="left"
            className="flex w-[280px] flex-col border-0 bg-[#0d0e11] p-0 text-white"
          >
            <SheetHeader className="border-b border-white/10 p-5 text-left">
              <SheetTitle className="sr-only">Điều hướng quản trị</SheetTitle>
              <AdminLogo onNavigate={() => setMobileOpen(false)} />
            </SheetHeader>
            <Navigation pathname={pathname} closeOnNavigate />
            <div className="border-t border-white/10 p-4">
              <Button
                variant="ghost"
                onClick={handleLogout}
                className="w-full justify-start text-zinc-400 hover:bg-red-500/10 hover:text-red-300"
              >
                <LogOut className="h-4 w-4" /> Đăng xuất
              </Button>
            </div>
            </SheetContent>
          </Sheet>
        </div>
      </header>

      <main className="min-h-screen p-4 sm:p-6 lg:ml-[260px] lg:p-8 xl:p-10">
        <div className="mx-auto w-full max-w-[1600px]">{children}</div>
      </main>
    </div>
  );
}
