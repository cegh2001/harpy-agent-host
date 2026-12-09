import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Harpy Agent Host — LangGraph + MCP + AG-UI",
  description:
    "Decoupled LangGraph.js orchestrator and live AG-UI trace inspector for Harpy Radar",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" className="dark">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
