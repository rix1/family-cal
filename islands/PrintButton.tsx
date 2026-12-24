export function PrintButton({ label }: { label: string }) {
  return (
    <button type="button" onClick={() => globalThis.print()} class="btn btn-primary">
      {label}
    </button>
  );
}
