/**
 * The PDF of `doc`, made again whenever `doc` changes, and none for null; until the current `doc`'s PDF is made it
 * reports loading, with no blob, so nothing prints or sends a copy picked before. The same as InvoicePrintTally's own
 * (not react-pdf's usePDF, whose one registry per page made two of them re-make each other's PDFs).
 */
import { useEffect, useState, type ReactElement } from "react";
import { pdf, type DocumentProps } from "@react-pdf/renderer";
import { logger } from "@/utils/logger";

export function usePdfOf(doc: ReactElement<DocumentProps> | null) {
  const [made, setMade] = useState<{ doc: ReactElement | null; blob: Blob | null; url: string | null }>({ doc: null, blob: null, url: null });
  useEffect(() => {
    if (!doc) return;
    let current = true;
    pdf(doc).toBlob().then(
      (blob) => { if (current) setMade({ doc, blob, url: URL.createObjectURL(blob) }); },
      (e) => {
        logger.error("Could not make the document PDF", e);
        if (current) setMade({ doc, blob: null, url: null });
      },
    );
    return () => { current = false; };
  }, [doc]);
  useEffect(() => () => { if (made.url) URL.revokeObjectURL(made.url); }, [made.url]);
  const ready = doc !== null && made.doc === doc;
  return { blob: ready ? made.blob : null, url: ready ? made.url : null, loading: doc !== null && !ready };
}
