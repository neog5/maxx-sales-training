import { Inter } from "next/font/google";
import "./globals.css";
import "./styles/learner.css";
import "./styles/admin.css";
import EnvironmentBanner, { appEnv, isProduction } from "@/components/EnvironmentBanner";

// Self-hosted at build time, with fallback metrics so text doesn't jump when it loads.
const inter = Inter({ subsets: ["latin"], weight: ["400", "500", "600", "700", "800"], variable: "--font-inter", display: "swap" });

export const metadata = {
  title: `${isProduction ? "" : `[${appEnv.toUpperCase()}] `}Maxx Orthopedics Sales Training`,
  description: "Maxx Orthopedics sales training and assessment portal",
  ...(isProduction ? {} : { robots: { index: false, follow: false } }),
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" className={inter.variable}>
      <body>
        <EnvironmentBanner />
        {children}
      </body>
    </html>
  );
}
