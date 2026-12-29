import { openHelp } from "../guides";
import { useWorkshop } from "../workshop";

/**
 * Quiet in-page link that opens Device Settings › Help to the guide for the
 * current screen, using `openHelp(...)` as the single way into Help.
 */
export default function PageHelpLink(props: {
  slug: string;
  heading?: string;
  label?: string;
  onBeforeOpen?: () => void;
}) {
  const ws = useWorkshop();
  return (
    <button
      type="button"
      className="linkish small page-help-link"
      onClick={() => {
        props.onBeforeOpen?.();
        openHelp(ws, props.slug, props.heading);
      }}
    >
      {props.label ?? "What does this page do?"}
    </button>
  );
}
