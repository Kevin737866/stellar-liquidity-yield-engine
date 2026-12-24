/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The SDK is consumed as TypeScript source (see the `paths` alias in
  // tsconfig.json) rather than as a prebuilt dependency, so Next has to be told
  // to compile it. Without this, webpack resolves the alias to ../sdk/src and
  // fails with "Module parse failed ... Unexpected token" on the first type-only
  // import it meets.
  transpilePackages: ['stellar-liquidity-yield-engine-sdk'],
  webpack: (config) => {
    // Importing the SDK entrypoint pulls in its Node-only modules (the file-backed
    // persistence layer uses `fs`). The UI only reaches the wallet-guard helpers,
    // which never touch it, so stub the Node built-ins out of the browser bundle
    // instead of failing the build with "Can't resolve 'fs'".
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      path: false,
      os: false,
      crypto: false,
    };
    return config;
  },
};

module.exports = nextConfig;
