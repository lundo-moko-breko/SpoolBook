/** The small metal "3D" badge that opens a file in the 3D viewer. */
export default function View3dButton(props: { name: string; onClick: () => void }) {
  return (
    <button type="button" className="view3d-btn" onClick={props.onClick} title="Look at it in 3D" aria-label={`3D view of ${props.name}`}>
      <img src="/art/view-3d.png" alt="" width={29} height={18} draggable={false} />
    </button>
  );
}
