import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-jakarta",
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "SISKA | Beranda",
    template: "SISKA | %s",
  },
  description: "Sarana pengaduan yang terstruktur dan menjaga kerahasiaan informasi.",
  icons: {
    // Aplikasi berjalan pada basePath /siska; URL ikon harus menyertakan prefix tersebut.
    icon: [{ url: "/siska/siska.png", type: "image/png" }],
    shortcut: [{ url: "/siska/siska.png", type: "image/png" }],
    apple: [{ url: "/siska/siska.png", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#155E38",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="id" className={jakarta.variable}>
      <body>
        <a href="#isi" className="skip-link">
          Lewati ke konten utama
        </a>
        {children}
      </body>
    </html>
  );
}
