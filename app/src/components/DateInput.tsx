/**
 * A date that can be left out. Phones only bring up a date wheel, with no way
 * to empty the box, so a date that's set gets its own × to take it away.
 */
export default function DateInput(props: { value: string; onChange: (v: string) => void; "aria-label"?: string }) {
  return (
    <span className="date-input">
      <input type="date" aria-label={props["aria-label"]} value={props.value} onChange={(e) => props.onChange(e.target.value)} />
      {props.value && (
        <button type="button" className="date-clear" aria-label="Clear the date" title="Clear the date" onClick={() => props.onChange("")}>×</button>
      )}
    </span>
  );
}
