import type { NextConfig } from "next";

// The backup route resolves 7-Zip at run time; trace only the binary for the platform being built.
const sevenZipBinary = `${process.platform === "darwin" ? "mac" : "linux"}/${process.arch}/7za`;

const nextConfig: NextConfig = {
  output: "standalone",
  reactStrictMode: true,
  agentRules: false,
  poweredByHeader: false,
  // next/image is not used; without this its public endpoint would still decode images for anyone.
  images: { unoptimized: true },
  allowedDevOrigins: ["127.0.0.1"],
  serverExternalPackages: ["better-sqlite3", "undici"],
  outputFileTracingIncludes: {
    "/api/backup": ["./scripts/read-backup.mjs", "./node_modules/7zip-bin/index.js", "./node_modules/7zip-bin/package.json", `./node_modules/7zip-bin/${sevenZipBinary}`],
    "/api/vm/install": ["./vm-agent/install.sh"],
    "/api/vm/server.py": ["./vm-agent/neuralnetui_vm.py"],
  },
  outputFileTracingExcludes: {
    "/*": ["./data/**/*", "./docs/**/*", "./design/**/*", "./scripts/test-*"],
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Permissions-Policy", value: "geolocation=(self)" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "SAMEORIGIN" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ],
    }, {
      // Stored files bring a stricter policy of their own (lib/served-files.ts), which one from here would replace.
      source: "/((?!api/uploads/|api/users/).*)",
      headers: [
        // Scripts and media stay open here: artifacts, Pyodide and images the person chose to load need them.
        { key: "Content-Security-Policy", value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; form-action 'self'" },
      ],
    }, {
      // The approval page hands a computer to another app: it must not be framed, and its address holds the request.
      source: "/oauth/:path*",
      headers: [{ key: "X-Frame-Options", value: "DENY" }, { key: "Content-Security-Policy", value: "frame-ancestors 'none'" }, { key: "Referrer-Policy", value: "no-referrer" }],
    }, {
      source: "/sso/:path*",
      headers: [{ key: "X-Frame-Options", value: "DENY" }, { key: "Content-Security-Policy", value: "frame-ancestors 'none'" }, { key: "Referrer-Policy", value: "no-referrer" }],
    }, {
      source: "/computer",
      headers: [{ key: "X-Frame-Options", value: "DENY" }],
    }, {
      // Browsers must always see the latest service worker script.
      source: "/sw.js",
      headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }],
    }];
  },
};

export default nextConfig;
