// client/vite.config.ts
import { defineConfig } from "vite";
import path from "path";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  // ADD THIS LINE - tells Vite where public folder is
  publicDir: path.resolve(__dirname, "../public"),

  plugins: [cloudflare()],
  resolve: {
    alias: {
      "@shared": path.resolve(__dirname, "../shared"),
    },
  },
  // server: {
  //   port: 5173,
  //   host: "0.0.0.0",
  //   open: true,
  //   allowedHosts: [
  //     "remi.local", // Add this line to whitelist your custom address
  //   ],
  // },
  server: {
    // 1. Allow Vite to respond to the Cloudflare tunnel domain
    //allowedHosts: [".trycloudflare.com"],
    //The developer should only add the specific tunnel host (e.g. allowedHosts: ["remi-abc123.trycloudflare.com"]) when actively tunneling — not a catch-all.
    //Also add a comment above explaining: "Set specific tunnel host here when using cloudflared; never use a wildcard suffix."
    // 2. Map incoming tunnel endpoints down to your local backend server port
    proxy: {
      // For real-time WebSockets (e.g., Socket.io)
      "/socket.io": {
        target: "http://127.0.0.1:3000", // Change to your actual backend server port
        ws: true, // Enable WebSocket proxying
        changeOrigin: true,
      },
      // For traditional REST API endpoints (if your backend uses them)
      "/api": {
        // 127.0.0.1, not `localhost`: the server binds IPv4 in development and
        // `localhost` resolves to ::1 on some systems, which refuses the
        // connection. Keep this in step with the other two proxies.
        target: "http://127.0.0.1:3000",
        changeOrigin: true,
      },
      "/uploads": {
        target: "http://127.0.0.1:3000",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    // Content-hashed JS/CSS go to /build/ so they can be cached immutably.
    // public/assets stays at /assets/ (unhashed, revalidated) because Phaser
    // loads those by a fixed path at runtime.
    assetsDir: "build",
    rollupOptions: {
      output: {
        manualChunks: {
          phaser: ["phaser"],
          socketio: ["socket.io-client"],
        },
      },
    },
  },
  optimizeDeps: {
    include: ["phaser", "socket.io-client"],
  },
});
