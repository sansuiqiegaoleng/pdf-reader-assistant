import { encodeAnnotations } from "./notes-pdf.mjs";

self.onmessage = async ({ data }) => {
  try {
    const bytes = await encodeAnnotations(data);
    self.postMessage({ bytes }, [bytes.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message || "PDF export failed", encrypted: error.encrypted });
  }
};
