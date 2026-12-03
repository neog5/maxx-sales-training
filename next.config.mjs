import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Shown in the account menu; bump package.json "version" for each release.
  env: { NEXT_PUBLIC_APP_VERSION: version },
  turbopack: {
    root: fileURLToPath(new URL(".", import.meta.url)),
  },
};
export default nextConfig;
