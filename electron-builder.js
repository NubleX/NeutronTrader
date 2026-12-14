module.exports = {
  appId: 'com.nublex.neutrontrader',
  productName: 'NeutronTrader',

  // Output to release/ so it never collides with Vite's dist/ folder
  directories: {
    buildResources: 'assets',
    output: 'release'
  },

  // Files packaged into the Electron app bundle
  files: [
    'dist/**/*',       // Vite-built React renderer
    'electron/**/*',   // Main-process modules (adapters, services, etc.)
    'main.js',         // Electron entry point
    'package.json'
  ],

  // The Bun engine sidecar (npm run engine:build): a self-contained binary, and the same engine bundled into one
  // file (dependencies pinned at build time) that electron/engineHost.js runs on the system Bun when a strategy
  // plugin is configured (a compiled binary cannot resolve the plugin's own node_modules).
  extraResources: [
    { from: 'build/engine', to: 'engine', filter: ['neutron-engine', 'server.js'] }
  ],

  linux: {
    category: 'Finance',
    target: ['AppImage', 'deb']
  },

  win: {
    target: 'nsis'
  },

  mac: {
    category: 'public.app-category.finance',
    target: 'dmg'
  }
};
