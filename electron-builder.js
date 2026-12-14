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

  // The Bun engine sidecar (npm run engine:build): one self-contained binary.
  extraResources: [
    { from: 'build/engine', to: 'engine', filter: ['neutron-engine'] }
  ],

  linux: {
    icon: 'assets/icons', // 16 to 1024 px PNGs, drawn from assets/icon.svg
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
