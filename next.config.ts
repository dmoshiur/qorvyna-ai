import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Allow production validation builds to write beside the live `.next`
  // directory, so a failed build cannot take the running local service down.
  distDir: process.env.QORVYNA_BUILD_DIST_DIR?.trim() || ".next",
  reactStrictMode: true,
  // Hide Next.js's dev badge in local browser sessions.
  devIndicators: false,
  // Next otherwise synthesizes an absolute 308 for /s/<slug>/ from the
  // internal upstream origin (often localhost:10000 behind a TLS proxy).
  // Public-site canonicalization is handled by the route using relative Location.
  skipTrailingSlashRedirect: true,
  eslint: { ignoreDuringBuilds: true },
  // Allow the Arena / e2b preview host to load the dev server.
  allowedDevOrigins: ["*.e2b.app"],
  experimental: {
    serverActions: { bodySizeLimit: "8mb" },
    // /api/chat/media accepts files up to 40 MiB. Next middleware clones the
    // request body before the route handler runs, so its default 10 MiB cap
    // truncates multipart uploads and makes request.formData() return no file.
    middlewareClientMaxBodySize: "50mb",
  },
  // PDFKit and Daytona SDK are Node server libraries; bundling them breaks
  // dynamic/native server imports. Keep them external on the server.
  serverExternalPackages: ["pdfkit", "@daytona/sdk"],
  // The PDF engine reads its embedded Unicode fonts from disk at runtime, so
  // they must be traced into the deployment output.
  outputFileTracingIncludes: {
    "/api/**/*": ["./src/lib/pdf/fonts/**"],
  },
  // User generated projects are a separate runtime data volume, never part of
  // the Next server bundle. Excluding this root also prevents NFT from
  // recursively expanding the dynamic local-project `users` directory.
  outputFileTracingExcludes: {
    "/*": ["./hosted-sites/**", "./hosted-sites/**/*"],
  },
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(self), geolocation=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
