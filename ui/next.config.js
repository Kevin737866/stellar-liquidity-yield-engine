const path = require('path');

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
    // The SDK sources live outside this app, at ../sdk/src. When webpack
    // resolves a bare import such as `stellar-sdk` *from those files*, the
    // normal walk-up search goes sdk/src -> sdk -> repo root and never reaches
    // ui/node_modules. That only appeared to work locally because the repo-root
    // node_modules happened to exist; the UI CI job installs dependencies in
    // ui/ alone, so the build failed there with "Can't resolve 'stellar-sdk'".
    // Adding this app's node_modules to the search path makes the SDK's imports
    // resolve from the dependencies this package actually declares.
    config.resolve.modules = [
      ...(config.resolve.modules ?? ['node_modules']),
      path.resolve(__dirname, 'node_modules'),
    ];

    // Importing the SDK entrypoint also pulls in its Node-only modules (the
    // file-backed persistence layer uses `fs`). The UI only reaches the
    // wallet-guard helpers, which never touch it, so stub the Node built-ins out
    // of the browser bundle instead of failing with "Can't resolve 'fs'".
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
