/** Renders PDF pages as JPEG images. */
import path from 'path';

export interface PdfPages {
  count: number;
  /** One page, 1-based, as a JPEG. */
  render(page: number): Promise<Buffer>;
  close(): Promise<void>;
}

const PAGE_WIDTH = 1200;
// A slide or poster can be far taller than wide; the canvas must stay bounded
const MAX_HEIGHT = 2400;

export async function openPdf(data: Uint8Array): Promise<PdfPages> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const root = path.join(process.cwd(), 'node_modules/pdfjs-dist');
  const task = pdfjs.getDocument({
    // pdf.js takes ownership of the bytes it is given
    data: new Uint8Array(data),
    standardFontDataUrl: `${root}/standard_fonts/`,
    cMapUrl: `${root}/cmaps/`,
    cMapPacked: true,
    wasmUrl: `${root}/wasm/`,
    verbosity: 0,
  });
  const document = await task.promise;

  return {
    count: document.numPages,
    async render(number) {
      const page = await document.getPage(number);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(PAGE_WIDTH / size.width, MAX_HEIGHT / size.height) });
      // Typed for the browser; under Node it creates @napi-rs/canvas canvases
      const factory = document.canvasFactory as any;
      const target = factory.create(viewport.width, viewport.height);
      try {
        await page.render({ canvas: target.canvas, viewport }).promise;
        return target.canvas.toBuffer('image/jpeg', 82) as Buffer;
      } finally {
        page.cleanup();
        factory.destroy(target);
      }
    },
    close: () => task.destroy(),
  };
}
