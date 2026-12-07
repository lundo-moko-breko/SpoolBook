import { useWorkshop } from "../workshop";
import AddTool from "./AddTool";
import FindTool, { type Mark } from "./FindTool";
import MoveTool from "./MoveTool";
import SmartTool from "./SmartTool";
import { useDeviceWorkflow } from "../workflow";
import { Flow } from "./Flow";
import { QuickActions } from "../pages/Home";

/** The guided phone tools, one at a time, full screen. Closing goes back home. */
export default function ToolPage(props: { tool?: string }) {
  const ws = useWorkshop();
  const close = () => ws.go("home");
  const t = props.tool ?? "look";
  const dev = useDeviceWorkflow();
  return (
    <div className="tool-page">
      {t === "actions" && (
        <Flow title="Quick actions" step="One tap each" onClose={close}>
          <div className="quick-actions"><QuickActions /></div>
        </Flow>
      )}
      {t === "add" && <AddTool onClose={close} />}
      {t === "move" && <MoveTool onClose={close} />}
      {t === "desiccant" && <FindTool key={t} desiccant onClose={close} />}
      {t === "look" && (dev.smart ? <SmartTool onClose={close} /> : <FindTool key={t} onClose={close} />)}
      {(t === "opened" || t === "dried" || t === "used") && <FindTool key={t} mark={t as Mark} onClose={close} />}
    </div>
  );
}
