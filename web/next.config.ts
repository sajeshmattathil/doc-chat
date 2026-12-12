import type { NextConfig } from "next";

const API_URL = process.env.API_URL || "http://127.0.0.1:4000";

const nextConfig: NextConfig = {
  // The browser only ever talks to this origin; /api/* is proxied to the Express server,
  // so the session cookie is first-party and no CORS is needed.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
  poweredByHeader: false,
  // Answers can take a while (slow model, cold start); the default 30s proxy timeout cuts them off.
  experimental: { proxyTimeout: 120_000 },
};

export default nextConfig;
