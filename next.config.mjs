/** @type {import('next').NextConfig} */

// Files pdf.js opens by path while drawing a page, which tracing cannot see
const pdfFiles = [
  './node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
  './node_modules/pdfjs-dist/standard_fonts/**',
  './node_modules/pdfjs-dist/cmaps/**',
  './node_modules/pdfjs-dist/wasm/**',
  './node_modules/@napi-rs/**',
];

const nextConfig = {
  experimental: {
    serverComponentsExternalPackages: ['@libsql/client', 'pdfjs-dist', '@napi-rs/canvas'],
    outputFileTracingIncludes: {
      '/api/drive-archive/take': pdfFiles,
      '/api/drive-archive/page': pdfFiles,
    },
  },
};

export default nextConfig;
