import { useEffect, useRef, useState } from "react";
import { findGuide } from "../guides";
import MarkdownView from "../markdown";
import { useWorkshop } from "../workshop";
import CloseX from "./CloseX";
import { portal } from "./portal";

const HEADING_PREFIX = "help-sheet-h-";

/** A help guide on top of an open form, so reading it never throws away what was typed. */
export default function HelpSheet(props: { slug: string; onClose: () => void }) {
  const ws = useWorkshop();
  const [at, setAt] = useState<{ slug: string; heading?: string }>({ slug: props.slug });
  const boxRef = useRef<HTMLDivElement>(null);
  const guide = findGuide(at.slug);
  useEffect(() => {
    const el = at.heading ? document.getElementById(`${HEADING_PREFIX}${at.heading}`) : null;
    if (el) el.scrollIntoView({ block: "start" });
    else if (boxRef.current) boxRef.current.scrollTop = 0;
  }, [at]);
  if (!guide) return null;
  return portal(
    <div className="overlay center" onClick={(e) => { e.stopPropagation(); props.onClose(); }}>
      <div ref={boxRef} className="modal help-sheet" role="dialog" aria-modal="true" aria-label={guide.title} onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>{guide.title}</h2>
        <MarkdownView
          source={guide.body}
          ws={ws}
          artifacts={[]}
          allowImages
          headingIdPrefix={HEADING_PREFIX}
          onOpenGuide={(slug, heading) => setAt((cur) => ({ slug: slug || cur.slug, heading }))}
        />
      </div>
    </div>
  );
}
