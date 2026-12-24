import type { NextConfig } from "next";

// The backup route resolves 7-Zip at run time; trace only the binary for the platform being built.
const sevenZipBinary = process.platform === "win32" ? `win/${process.arch}/7za.exe` : `${process.platform === "darwin" ? "mac" : "linux"}/${process.arch}/7za`;

const nextConfig: NextConfig = {
  output: "standalone",
  reactStrictMode: true,
  agentRules: false,
  allowedDevOrigins: ["127.0.0.1"],
  serverExternalPackages: ["better-sqlite3"],
  outputFileTracingIncludes: {
    "/api/backup": ["./node_modules/7zip-bin/index.js", "./node_modules/7zip-bin/package.json", `./node_modules/7zip-bin/${sevenZipBinary}`],
    "/api/vm/install": ["./vm-agent/install.sh"],
    "/api/vm/server.py": ["./vm-agent/neuralnetui_vm.py"],
  },
  outputFileTracingExcludes: {
    "/*": ["./data/**/*", "./installer/**/*"],
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [{ key: "Permissions-Policy", value: "geolocation=(self)" }],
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
