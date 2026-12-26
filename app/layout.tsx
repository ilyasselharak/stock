import type { Metadata } from "next";
import { Readex_Pro } from "next/font/google";
import "./globals.css";
import { I18nProvider } from "@/lib/i18n";
import { ToastProvider } from "@/components/toast";
import { isStaging } from "@/lib/environment";

// One family drawn for both Arabic and Latin.
const readex = Readex_Pro({
  variable: "--font-readex",
  subsets: ["arabic", "latin"],
});

export const metadata: Metadata = {
  title: "Gestion de Stock | Stock Management",
  description: "Stock & credit management system for small business",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="fr"
      className={`${readex.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {isStaging() && (
          <p className="bg-amber-400 px-4 py-1 text-center text-xs font-semibold text-amber-950">STAGING — données de test</p>
        )}
        <I18nProvider>
          <ToastProvider>{children}</ToastProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
