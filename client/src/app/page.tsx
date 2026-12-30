import Header from "../components/Header";

import Footer from "../components/Footer";
import Home from "./home/page";

// Route "/" phải là dynamic tại đây (config trong app/home/page.tsx chỉ áp
// dụng cho route /home, không lan sang component được import). Nếu không, Next
// prerender "/" lúc build — build chạy khi API lỗi/chưa sẵn sàng sẽ đóng băng
// HTML rỗng (mất sản phẩm nổi bật) với cache rất dài.
export const dynamic = "force-dynamic";
export const revalidate = 60;

export default function HomePage() {
  return (
    <div className="min-h-screen overflow-x-hidden bg-[#f7f8fa]">
      <Header />
      <main className="pt-[110px] sm:pt-[115px] md:pt-[120px]">
        <Home></Home>
      </main>
      <Footer />
    </div>
  );
}
