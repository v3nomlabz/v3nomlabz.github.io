/* Background worker: reads and checks model files so the page never freezes. */
const FFLATE = 'https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js';
const OCCT = 'https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/';
let occt = null;

self.onmessage = async (e) => {
  try {
    const { processJob, transferables } = await import('./geometry.js');
    const items = await processJob(e.data, {
      stage: (text) => self.postMessage({ stage: text }),
      unzip: async () => (await import(FFLATE)).unzipSync,
      cad: async () => {
        if (!occt) {
          importScripts(OCCT + 'occt-import-js.js');
          occt = await self.occtimportjs({ locateFile: (f) => OCCT + f });
        }
        return occt;
      },
    });
    self.postMessage({ items, plates: items.plates, loose: items.loose }, transferables(items));
  } catch (err) {
    self.postMessage({ error: String((err && err.message) || err), parts: (err && err.parts) || 0 });
  }
};
self.postMessage({ ready: true });
