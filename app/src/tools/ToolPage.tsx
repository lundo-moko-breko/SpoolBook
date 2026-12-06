import { useWorkshop } from "../workshop";
import AddTool from "./AddTool";
import FindTool, { type Mark } from "./FindTool";
import MoveTool from "./MoveTool";

/** The guided phone tools, one at a time, full screen. Closing goes back home. */
export default function ToolPage(props: { tool?: string }) {
  const ws = useWorkshop();
  const close = () => ws.go("home");
  const t = props.tool ?? "look";
  return (
    <div className="tool-page">
      {t === "add" && <AddTool onClose={close} />}
      {t === "move" && <MoveTool onClose={close} />}
      {t === "desiccant" && <FindTool key={t} desiccant onClose={close} />}
      {(t === "look" || t === "opened" || t === "dried" || t === "used") && <FindTool key={t} mark={t === "look" ? undefined : (t as Mark)} onClose={close} />}
    </div>
  );
}
